/**
 * Structured exit status on the model-facing receipt — the regression suite
 * for the `[dsh-exit-status]` line, the `$LASTEXITCODE` epilogue behind
 * `last_exit_code`, and the self-report mismatch warning.
 *
 * These run the REAL `@deepseek-ai/dsh-pwsh-local` executor through
 * `ctx.tools.execute()`, because every fact here is about what a real
 * PowerShell process reports: its own exit code, the native child status its
 * script left in `$LASTEXITCODE`, and the text a script can print to look
 * successful. The suite self-skips when no usable `pwsh` resolves.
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
import { PwshLocalExecutor, resolvePwshPath } from '@deepseek-ai/dsh-pwsh-local'
import * as ToolPwsh from '@deepseek-ai/dsh-tool-pwsh'
import * as ShellEnvPlugin from '@deepseek-ai/dsh-shell-env'
import { processSources } from '../src/background.ts'
import { LAST_EXIT_CODE_MARKER, stripLastExitCode } from '../src/render.ts'

const testToolSignal = new AbortController().signal

const hasPwsh = spawnSync(resolvePwshPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$true'], { encoding: 'utf8' }).status === 0

/** Normalize PowerShell's platform line endings (CRLF on Windows, LF elsewhere). */
const lf = (text: string): string => text.replace(/\r\n/g, '\n')

let ctx: Context
let callCounter = 0

/**
 * Compose the tool over the real executor with the given tool config.
 * @param config - the pwsh tool's own configuration for this composition.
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
  await composed.plugin(PwshLocalExecutor, { timeoutMs: 20_000, graceMs: 200 })
  await composed.plugin(ToolPwsh, config)
  return composed
}

/** Execute one `pwsh` call through the registry. */
function call(command: string, timeoutMs?: number) {
  return ctx.tools.execute({
    signal: testToolSignal,
    callId: ToolCallId(`ex-${++callCounter}`),
    name: 'pwsh',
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
    expect(stripLastExitCode(`${LAST_EXIT_CODE_MARKER}\r\n`)).toEqual({ text: '', lastExitCode: null })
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
})

describe.skipIf(!hasPwsh)('structured exit status on the pwsh receipt', () => {
  beforeEach(async () => {
    ctx = await compose({ promoteOnTimeout: false })
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('reports exit 1 as a structured field and still does not flip isError', async () => {
    const result = await call('Write-Output "about to exit 1"; exit 1')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 1, aborted: false })
    expect(lf(text(result)))
      .toBe('about to exit 1\n[dsh-exit-status] exit_code=1 last_exit_code=null\n[exit code: 1]')
  })

  it.skipIf(process.platform !== 'win32')('reports the native child status a normal end leaves in $LASTEXITCODE', async () => {
    // The pwsh process exits 0 here: only `$LASTEXITCODE` remembers the child.
    const result = await call('cmd /c exit 3; Write-Output "child failed, script continued"')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 0, lastExitCode: 3 })
    expect(lf(text(result)))
      .toBe('child failed, script continued\n[dsh-exit-status] exit_code=0 last_exit_code=3')
  })

  it('keeps the real exit code authoritative when the body claims another one', async () => {
    const result = await call('Write-Output "[exit code: 5]"')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 0, lastExitCode: null })
    expect(lf(text(result))).toBe(
      '[exit code: 5]\n'
      + '[dsh-exit-status] exit_code=0 last_exit_code=null\n'
      + '[dsh-warning] self-reported exit code 5 does not match actual exit_code=0',
    )
  })

  it.skipIf(process.platform !== 'win32')('names the match when a claim is the child status, not the process status', async () => {
    // The gt-F03 shape: a Tee-style script echoes the bat's code while the
    // pwsh process itself exits 0.
    const result = await call('cmd /c exit 999; Write-Output "[exit=999]"')
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 0, lastExitCode: 999 })
    expect(lf(text(result))).toBe(
      '[exit=999]\n'
      + '[dsh-exit-status] exit_code=0 last_exit_code=999\n'
      + '[dsh-warning] self-reported exit code 999 does not match actual exit_code=0 (matches last_exit_code=999)',
    )
  })

  it('keeps exit_code but reports no last_exit_code when the epilogue cannot run', async () => {
    const result = await call('Write-Output "before the throw"; throw "boom"')
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 1, lastExitCode: null })
    // The terminating error ends the script before the epilogue, so the
    // structured line still states the process status with no `last_exit_code`;
    // PowerShell colourises its own exception text, hence the fragment checks.
    const receipt = lf(text(result))
    expect(receipt).toContain('before the throw\n[stderr]\n')
    expect(receipt).toContain('[dsh-exit-status] exit_code=1 last_exit_code=null\n[exit code: 1]')
  })

  it('still reports the partial output a timed-out call had flushed', async () => {
    const result = await call('Start-Sleep -Seconds 60', 100)
    if (result.isError) throw new Error('expected a timed-out foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', timedOut: true, aborted: false })
    // The negative control: an interrupted run keeps its markers and gains no
    // status line (its exit code describes the kill, not the command).
    expect(lf(text(result))).toContain('[timed out after 100ms]')
    expect(lf(text(result))).not.toContain('[dsh-exit-status]')
  })
})

describe.skipIf(!hasPwsh)('the self-report warning is a hot switch', () => {
  beforeEach(async () => {
    ctx = await compose({ promoteOnTimeout: false, warnOnSelfReportedExitCode: false })
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('silences the warning while keeping the structured status line', async () => {
    const result = await call('Write-Output "[exit code: 5]"')
    if (result.isError) throw new Error('expected a foreground result')
    expect(lf(text(result))).toBe('[exit code: 5]\n[dsh-exit-status] exit_code=0 last_exit_code=null')
  })
})
