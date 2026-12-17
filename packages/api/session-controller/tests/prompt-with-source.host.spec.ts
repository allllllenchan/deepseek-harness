/** In-process producer-owned prompt source seam over the real AgentLoop and Session Remote owner. */
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { SessionPromptRequest, SessionRequestId } from '../src/types.ts'
import { createSessionTestController } from './test-remote.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'session-lab-message': {
      kind: 'session-lab-message'
      rpcId?: string
      senderSessionId?: string
      tool?: string
    }
    'session-lab-notice': {
      kind: 'session-lab-notice'
      rpcId?: string
      subjectSessionId?: string
      tool?: string
    }
  }
}

async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  const adapter = new MockAdapter([textResponse('done'), textResponse('done'), textResponse('done')])
  ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
  const controller = await createSessionTestController(ctx, {
    defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }),
    cwd: '/workspace',
  })
  const agent = await ctx.agentLoop.create(SessionId('prompt-source'), { provider: 'mock', model: 'mock' })
  const request = (
    id: string,
    content: SessionPromptRequest['content'] = [{ type: 'text', text: 'hello' }],
    mode: SessionPromptRequest['mode'] = 'queue',
  ): SessionPromptRequest => ({
    sessionId: agent.id, requestId: id as SessionRequestId, content, mode,
  })
  const signal = new AbortController().signal
  return { controller, agent, adapter, request, signal }
}

describe('SessionController.promptWithSource', () => {
  it('rejects reserved, malformed, and empty-content requests before admission', async () => {
    const { controller, agent, adapter, request, signal } = await setup()
    const invalidSources: readonly unknown[] = [
      null,
      undefined,
      [],
      'session-lab-message',
      1,
      { kind: '' },
      { kind: 1 },
      { kind: 'user' },
      { kind: 'retry' },
      { kind: 'plugin' },
      { kind: 'plugin:tools-ptc' },
    ]
    for (const source of invalidSources) {
      await expect(controller.promptWithSource(request('invalid-source'), source, signal))
        .rejects.toMatchObject({ code: 'gateway/bad-request' })
    }
    await expect(controller.promptWithSource(request('empty-content', []), { kind: 'session-lab-message' }, signal))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(controller.promptWithSource(
      request('blank-content', [{ type: 'text', text: ' \n\t' }]),
      { kind: 'session-lab-message' },
      signal,
    )).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(agent.inbox.nextTurn).toEqual([])
    expect(adapter.requests).toHaveLength(0)
  })

  it('writes the host-owned rpcId and retains producer fields on the durable message', async () => {
    const { controller, agent, adapter, request, signal } = await setup()
    const source = {
      kind: 'session-lab-message',
      senderSessionId: 'sender-session',
      tool: 'nudge_session',
      rpcId: 'caller-rpc',
      principal: { kind: 'guest' },
    }
    await expect(controller.promptWithSource(request('host-rpc'), source, signal)).resolves.toEqual({ accepted: true })
    await agent.whenIdle()
    const sources = agent.session.snapshotEvents()
      .flatMap(event => event.type === 'user/message' ? [event.data.source] : [])
    expect(sources).toHaveLength(1)
    expect(sources[0]).toEqual({
      kind: 'session-lab-message',
      senderSessionId: 'sender-session',
      tool: 'nudge_session',
      rpcId: 'host-rpc',
    })
    expect(adapter.requests).toHaveLength(1)
  })

  it('accepts a replayed requestId from a producer-owned source without enqueueing twice', async () => {
    const { controller, agent, adapter, request, signal } = await setup()
    const source = {
      kind: 'session-lab-notice',
      subjectSessionId: 'target-session',
      tool: 'session_subscribe',
    }
    const replay = request('stable-request')
    await expect(controller.promptWithSource(replay, source, signal)).resolves.toEqual({ accepted: true })
    await agent.whenIdle()
    await expect(controller.promptWithSource(replay, source, signal)).resolves.toEqual({ accepted: true })
    await agent.whenIdle()
    expect(adapter.requests).toHaveLength(1)
    const sources = agent.session.snapshotEvents()
      .flatMap(event => event.type === 'user/message' ? [event.data.source] : [])
    expect(sources).toHaveLength(1)
    expect(sources[0]).toEqual({
      kind: 'session-lab-notice',
      subjectSessionId: 'target-session',
      tool: 'session_subscribe',
      rpcId: 'stable-request',
    })
  })

  it('is not exposed as a Remote method', async () => {
    const { controller } = await setup()
    expect(remoteMethods(controller).map(marker => marker.method)).not.toContain('promptWithSource')
  })
})
