/**
 * Model-facing result rendering for the pwsh tool — the PowerShell twin of
 * `dsh-tool-bash`'s renderer: stdout, a marked stderr section, sandbox
 * denial/runner-failure markers (with the same-turn escalation hint), and
 * truncation notices with spill paths, then exit-status markers. Non-zero
 * exits are reported, not errored — the model decides how to react; only
 * infrastructure failures (spawn errors, aborts) surface as isError
 * results.
 *
 * @module @deepseek-ai/dsh-tool-pwsh/render
 */

import type { ShellSandboxInfo, CollectedOutput } from '@deepseek-ai/dsh-shell'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { escalationHintMarker, sandboxDenialMarker } from '@deepseek-ai/dsh-sandbox'

/* jscpd:ignore-start -- deliberate twin of dsh-tool-bash/render.ts (Agent Note). */

/**
 * The harness-owned sentinel a foreground command's appended epilogue writes,
 * immediately followed by the `$LASTEXITCODE` the script left behind (empty
 * when the variable was unset). The receipt never shows the sentinel: the
 * executed command carries it and {@link stripLastExitCode} takes it back out
 * of the captured stream, so the value becomes a structured field instead of
 * text the model has to trust.
 */
export const LAST_EXIT_CODE_MARKER = '__DSH_LASTEXITCODE__='

/**
 * The epilogue appended to one foreground command (on its own line, one
 * newline after the model's script):
 *
 * ```powershell
 * Write-Output ('__DSH_LASTEXITCODE__=' + $LASTEXITCODE)
 * ```
 *
 * It runs after the script's last statement and reports the final
 * `$LASTEXITCODE` — the native child's status, which the pwsh process's own
 * exit code does not carry. `Write-Output` (a cmdlet) rather than
 * `[Console]::Out` keeps it working in the sandbox's ConstrainedLanguage mode.
 *
 * What this cannot see, by construction: a script that ends with `exit N`
 * (the sentinel never runs, so the value is unknown and `exit_code` alone is
 * authoritative), and a script that redirects its own stdout to a file (the
 * sentinel goes with it). Both degrade to `last_exit_code=null`; neither is an
 * error, and neither changes `exit_code`.
 */
export const LAST_EXIT_CODE_EPILOGUE = `Write-Output ('${LAST_EXIT_CODE_MARKER}' + $LASTEXITCODE)`

/** Author-written exit-code claims the receipt must not treat as evidence. */
const SELF_REPORTED_EXIT_CODE = /\[exit(?: code)?\s*[:=]\s*(\d+)\]/g

/**
 * Append the {@link LAST_EXIT_CODE_EPILOGUE} to one foreground command. The
 * separator is a newline rather than `;` so a trailing `#` comment cannot
 * swallow the epilogue.
 * @param command - the model's own script.
 * @returns the command the executor runs: the script, then the sentinel epilogue.
 */
export function withLastExitCodeEpilogue(command: string): string {
  return `${command}\n${LAST_EXIT_CODE_EPILOGUE}`
}

/**
 * Take the sentinel line out of a captured stream and report the value it
 * carried — the inverse of {@link withLastExitCodeEpilogue}. Every occurrence
 * is removed (a script that prints the literal marker would otherwise leave
 * text behind), and the value comes from the LAST occurrence, which is always
 * the harness's own epilogue because it runs last.
 * @param text - one captured stream (stdout for a real run).
 * @returns the stream text without sentinel lines, plus the reported
 *   `$LASTEXITCODE` — a number, or `null` when the epilogue never ran, the
 *   variable was unset, or the value was not a plain integer.
 */
export function stripLastExitCode(text: string): { text: string; lastExitCode: number | null } {
  if (!text.includes(LAST_EXIT_CODE_MARKER)) return { text, lastExitCode: null }
  let stripped = text
  let lastExitCode: number | null = null
  let last = true
  for (;;) {
    const at = stripped.lastIndexOf(LAST_EXIT_CODE_MARKER)
    if (at < 0) break
    // The value runs to the end of the sentinel's line; its own newline leaves
    // with it so a stripped stream is byte-identical to the unwrapped one.
    const valueEnd = stripped.indexOf('\n', at)
    const raw = stripped.slice(at + LAST_EXIT_CODE_MARKER.length, valueEnd < 0 ? stripped.length : valueEnd)
    if (last) {
      const value = raw.replace(/\r$/, '').trim()
      lastExitCode = /^\d+$/.test(value) ? Number(value) : null
      last = false
    }
    stripped = stripped.slice(0, at) + stripped.slice(valueEnd < 0 ? stripped.length : valueEnd + 1)
  }
  return { text: stripped, lastExitCode }
}

/** Options a composition passes to its renderer. */
export interface RenderOptions {
  /**
   * Warn when the command's own output claims an exit code that differs from
   * the real one (default true). A hot-switchable config so an operator can
   * silence the heuristic while keeping the structured field.
   */
  warnOnSelfReportedExitCode?: boolean
}

/** Append the truncation notice (with the full-output spill path) to a stream's text. */
function streamText(output: CollectedOutput): string {
  if (!output.truncated) return output.text
  return `${output.text}\n[output truncated; full output: ${output.spillPath ?? '(unavailable)'}]`
}

/** The renderable foreground result shape (the schema-derived value, no `kind`). */
export interface RenderablePwshResult {
  exitCode: number | null
  /**
   * The `$LASTEXITCODE` the script left behind, as taken from the sentinel
   * epilogue — `null` when the epilogue never ran (an explicit `exit`, a
   * terminating error) or the variable was unset. Absent on results built
   * before this field existed.
   */
  lastExitCode?: number | null
  signal: string | null
  timedOut: boolean
  /** The reason the command was stopped from outside the call, when a job kill ended it. */
  stopped?: string
  timeoutMs: number
  stdout: CollectedOutput
  stderr: CollectedOutput
  sandbox?: ShellSandboxInfo
}

/** Render one `last_exit_code` value: the number, else the literal `null`. */
function formatLastExitCode(lastExitCode: number | null | undefined): string {
  return lastExitCode === null || lastExitCode === undefined ? 'null' : String(lastExitCode)
}

/**
 * The structured exit-status marker and, when the body claims a different
 * code, the mismatch warning. Both are harness-authored: they are appended
 * after the body, so a code the command prints itself can never be mistaken
 * for either — and `exit_code` is the process's own exit code, never a value
 * read back out of the output.
 * @param result - the completed foreground run.
 * @param body - the rendered output body, before any marker.
 * @param options - the composition's rendering options.
 * @returns the markers to append, status line first; empty for a run without a
 *   completed process status (interrupted, denied, or no exit code at all).
 */
function exitStatusMarkers(result: RenderablePwshResult, body: string, options: RenderOptions): string[] {
  if (result.exitCode === null) return []
  // An interrupted or denied run reports its interruption instead: its exit
  // code describes the kill, not the command.
  if (result.timedOut || result.stopped !== undefined || result.signal !== null) return []
  if (result.sandbox?.denied === true) return []
  const lines = [`[dsh-exit-status] exit_code=${result.exitCode} last_exit_code=${formatLastExitCode(result.lastExitCode)}`]
  if (options.warnOnSelfReportedExitCode ?? true) {
    for (const claimed of selfReportedExitCodes(body)) {
      if (claimed === result.exitCode) continue
      const tail = claimed === result.lastExitCode ? ` (matches last_exit_code=${claimed})` : ''
      lines.push(`[dsh-warning] self-reported exit code ${claimed} does not match actual exit_code=${result.exitCode}${tail}`)
    }
  }
  return lines
}

/** The distinct exit codes the body claims, ascending, so the warning list is stable. */
function selfReportedExitCodes(body: string): number[] {
  const claimed = new Set<number>()
  for (const match of body.matchAll(SELF_REPORTED_EXIT_CODE)) {
    if (match[1] !== undefined) claimed.add(Number(match[1]))
  }
  return [...claimed].sort((left, right) => left - right)
}

/**
 * Shape one finished run into the text the model sees: stdout, then a marked
 * stderr section, then exit-status markers, matching the bash tool's story —
 * a clean exit (0, no signal) produces no legacy exit marker, but every run
 * that settled without interruption states its status in the structured
 * `[dsh-exit-status]` line.
 * @param result - the completed foreground run from the executor.
 * @param escalationModes - the escalation targets this composition advertises;
 *   non-empty adds the same-turn escalation hint after a denial marker
 *   (default `[]`: no hint).
 * @param options - the composition's rendering options (default: warn on a
 *   self-report mismatch).
 * @returns the model-facing text: output body (or `(no output)`), then the
 *   structured status line, any mismatch warning, then any timeout/signal/exit
 *   markers, each on its own line. The legacy exit marker stays last because
 *   `parseExitStatus` anchors there.
 */
export function renderPwshResult(
  result: RenderablePwshResult,
  escalationModes: readonly SandboxMode[] = [],
  options: RenderOptions = {},
): string {
  const out = streamText(result.stdout)
  const err = streamText(result.stderr)

  let body = out
  if (err.length > 0) {
    // Single newline between sections (stdout usually ends with one already).
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${err}`
  }
  if (body.length === 0) body = '(no output)'

  const markers: string[] = []
  // Keep the exit marker last because parseExitStatus anchors there.
  if (result.sandbox?.denied) {
    markers.push(sandboxDenialMarker(result.sandbox.mode))
    // Hint only when the composition exposes escalation, before the final exit marker.
    if (escalationModes.length > 0) {
      markers.push(escalationHintMarker('command'))
    }
  }
  // A command may trap the termination and exit 0 after timeout; still report interruption.
  if (result.timedOut) markers.push(`[timed out after ${result.timeoutMs}ms]`)
  // A kill from outside the call (the human stopping its job) is not a
  // command failure: the reason tells the model not to retry.
  if (result.stopped !== undefined) markers.push(`[stopped: ${result.stopped}]`)
  // The structured status sits before the legacy marker so `parseExitStatus`
  // (and the UI exit pill) keeps its end-of-text anchor.
  markers.push(...exitStatusMarkers(result, body, options))
  if (result.signal !== null) {
    markers.push(`[killed by signal: ${result.signal}]`)
  } else if (result.exitCode !== 0) {
    markers.push(`[exit code: ${result.exitCode}]`)
  }
  if (markers.length === 0) return body

  if (!body.endsWith('\n')) body += '\n'
  return body + markers.join('\n')
}

/**
 * Shape a foreground call that stopped waiting into the text the model sees:
 * the output captured so far (one consuming registry read taken at that
 * point, so `job_output` continues exactly after it), then the still-running
 * marker and the job hand-off guidance.
 * @param promoted - the promoted result value: the job id, the wait that
 *   expired, and the output so far.
 * @returns the model-facing text for a promoted call.
 */
export function renderPwshPromoted(promoted: { jobId: string; timeoutMs: number; output: string }): string {
  const body = promoted.output.length > 0
    ? promoted.output.endsWith('\n') ? promoted.output : `${promoted.output}\n`
    : ''
  return `${body}[still running after ${promoted.timeoutMs}ms; moved to background job ${promoted.jobId}]\n`
    + 'The command keeps running in the background. You will be notified when it finishes; '
    + 'read newer output with job_output, stop it with job_kill.'
}

/**
 * Shape the one consuming registry read a foreground call embeds in its
 * result when it stops waiting: the output produced so far, plus the
 * dropped-output notice (naming the job's spill files) when the model cursor
 * fell behind the ring, and the sandbox notices. Later `job_output` reads
 * render the same ring through the job tools.
 * @param delta - the read's chunks as rendered text.
 * @param lossy - whether bytes before the delta were evicted unread.
 * @param spillPaths - the complete-stream files the job currently advertises.
 * @param sandbox - settled sandbox facts, when this was a confined process.
 * @param escalationModes - escalation targets advertised by this composition.
 * @returns the delta text with any loss or sandbox notice appended.
 */
export function renderPwshJobRead(
  delta: string,
  lossy: boolean,
  spillPaths: readonly string[],
  sandbox?: ShellSandboxInfo,
  escalationModes: readonly SandboxMode[] = [],
): string {
  const notices: string[] = []
  if (lossy) {
    notices.push(`[some output was dropped from memory; full output: ${spillPaths.length > 0 ? spillPaths.join(', ') : '(unavailable)'}]`)
  }
  if (sandbox?.runnerFailed) {
    notices.push(`[sandbox: the sandbox runner itself failed under ${sandbox.mode} mode — the command did not run; this is a sandbox problem, not a command failure]`)
  } else if (sandbox?.denied) {
    notices.push(sandboxDenialMarker(sandbox.mode))
    if (escalationModes.length > 0) {
      notices.push(escalationHintMarker('command'))
    }
  }
  if (notices.length === 0) return delta
  return `${delta}${delta.length > 0 && !delta.endsWith('\n') ? '\n' : ''}${notices.join('\n')}`
}
/* jscpd:ignore-end */
