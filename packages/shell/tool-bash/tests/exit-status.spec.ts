/**
 * Structured exit status on the model-facing bash receipt — the twin of
 * `dsh-tool-pwsh`'s `exit-status.spec.ts`: the `[dsh-exit-status]` line, the
 * `$?` epilogue behind `last_exit_code`, and the self-report mismatch warning,
 * over the REAL `@deepseek-ai/dsh-bash-local` executor.
 *
 * Windows lanes skip this package wholesale (no POSIX shell); the Linux lanes
 * hold it. The suite self-skips when no usable `bash` resolves.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import BashLocalExecutor from '@deepseek-ai/dsh-bash-local'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as ShellEnvPlugin from '@deepseek-ai/dsh-shell-env'
import { processSources } from '../src/background.ts'
import { LAST_EXIT_CODE_MARKER, stripLastExitCode, withLastExitCodeEpilogue } from '../src/render.ts'

const testToolSignal = new AbortController().signal

const hasBash = spawnSync('bash', ['-c', 'true'], { encoding: 'utf8' }).status === 0

let ctx: Context
let callCounter = 0

/**
 * Compose the tool over the real executor with the given tool config.
 * @param config - the bash tool's own configuration for this composition.
 * @returns the composed context.
 */
async function compose(config: Record<string, unknown>): Promise<Context> {
  const composed = new Context()
  await composed.plugin(SystemPrompt)
  await composed.plugin(ToolRuntime)
  await composed.plugin(LocalJobRegistry)
  await composed.plugin(ToolJobs)
  await composed.plugin(LocalSubprocessRuntime)
  await composed.plugin(ShellEnvPlugin)
  await composed.plugin(BashLocalExecutor, { timeoutMs: 20_000, graceMs: 200 })
  await composed.plugin(ToolBash, config)
  return composed
}

/** Execute one `bash` call through the registry. */
function call(command: string, timeoutMs?: number) {
  return ctx.tools.execute({
    signal: testToolSignal,
    callId: ToolCallId(`exb-${++callCounter}`),
    name: 'bash',
    arguments: { command, description: 'exit-status fixture', ...timeoutMs !== undefined ? { timeoutMs } : {} },
  })
}

/** The rendered receipt text. */
function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

describe('last-exit-code plumbing', () => {
  it('strips the sentinel line and reports the value it carried', () => {
    expect(stripLastExitCode(`hi\n${LAST_EXIT_CODE_MARKER}3\n`)).toEqual({ text: 'hi\n', lastExitCode: 3 })
  })

  it('strips every occurrence and takes the last value, which is the harness epilogue', () => {
    expect(stripLastExitCode(`${LAST_EXIT_CODE_MARKER}1\nx\n${LAST_EXIT_CODE_MARKER}7\n`))
      .toEqual({ text: 'x\n', lastExitCode: 7 })
  })

  it('reports null when the epilogue never ran or reported nothing', () => {
    expect(stripLastExitCode('hi\n')).toEqual({ text: 'hi\n', lastExitCode: null })
    expect(stripLastExitCode(`${LAST_EXIT_CODE_MARKER}\n`)).toEqual({ text: '', lastExitCode: null })
  })

  it('keeps a promoted job\'s later reads free of the sentinel', () => {
    const reads = `out\n${LAST_EXIT_CODE_MARKER}0\n`
    const sources = processSources(() => ({
      observed: {
        stdout: { readFrom: (fromByte: number) => ({ text: reads.slice(fromByte), nextOffset: reads.length, lossy: false }) },
        stderr: { readFrom: (fromByte: number) => ({ text: '', nextOffset: fromByte, lossy: false }) },
      },
    }))
    expect(sources[0]?.read(0).text).toBe('out\n')
  })

  it('wraps the script with the status capture and re-exits it, so exit_code cannot move', () => {
    // `bash -c` reports its last command's status, so the epilogue has to exit
    // with the captured value itself; the wrapper is three lines closing with it.
    expect(withLastExitCodeEpilogue('echo hi').split('\n').at(-1)).toBe('exit "$__dsh_status"')
  })
})

describe.skipIf(!hasBash)('structured exit status on the bash receipt', () => {
  beforeEach(async () => {
    ctx = await compose({ promoteOnTimeout: false })
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('reports exit 1 as a structured field and still does not flip isError', async () => {
    const result = await call('echo "about to exit 1"; exit 1')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 1, aborted: false })
    expect(text(result)).toBe('about to exit 1\n[dsh-exit-status] exit_code=1 last_exit_code=null\n[exit code: 1]')
  })

  it('reports the status the shell ends with, which is also its own exit code', async () => {
    // Unlike pwsh, `bash -c` already exits with its last command's status, so
    // `last_exit_code` restates `exit_code` here — the field exists on both
    // tools for one audit surface, and only pwsh can hold a different number.
    const result = await call("echo hi; sh -c 'exit 3'")
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 3, lastExitCode: 3 })
    expect(text(result)).toBe('hi\n[dsh-exit-status] exit_code=3 last_exit_code=3\n[exit code: 3]')
  })

  it('keeps the real exit code authoritative when the body claims another one', async () => {
    const result = await call("printf '[exit code: 5]\\n'")
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 0, lastExitCode: 0 })
    expect(text(result)).toBe(
      '[exit code: 5]\n'
      + '[dsh-exit-status] exit_code=0 last_exit_code=0\n'
      + '[dsh-warning] self-reported exit code 5 does not match actual exit_code=0',
    )
  })

  it('keeps exit_code but reports no last_exit_code when the epilogue cannot run', async () => {
    const result = await call('echo "before exit"; exit 7')
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 7, lastExitCode: null })
    expect(text(result)).toBe('before exit\n[dsh-exit-status] exit_code=7 last_exit_code=null\n[exit code: 7]')
  })

  it('reports no last_exit_code when the script redirects its own stdout away', async () => {
    const result = await call('exec > /dev/null; echo hidden')
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 0, lastExitCode: null })
    expect(text(result)).toBe('(no output)\n[dsh-exit-status] exit_code=0 last_exit_code=null')
  })

  it('keeps the interruption markers and adds no status line when the wait expires', async () => {
    const result = await call('sleep 60', 100)
    if (result.isError) throw new Error('expected a timed-out foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', timedOut: true, aborted: false })
    expect(text(result)).toContain('[timed out after 100ms]')
    expect(text(result)).not.toContain('[dsh-exit-status]')
  })
})

describe.skipIf(!hasBash)('the self-report warning is a hot switch (bash)', () => {
  beforeEach(async () => {
    ctx = await compose({ promoteOnTimeout: false, warnOnSelfReportedExitCode: false })
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('silences the warning while keeping the structured status line', async () => {
    const result = await call("printf '[exit code: 5]\\n'")
    if (result.isError) throw new Error('expected a foreground result')
    expect(text(result)).toBe('[exit code: 5]\n[dsh-exit-status] exit_code=0 last_exit_code=0')
  })
})
