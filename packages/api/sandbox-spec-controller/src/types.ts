/**
 * Wire shapes for the `sandboxSpec` Remote namespace.
 *
 * Deliberately FLAT with optional fields (not a discriminated union): the
 * generated Remote codec builds its schema from these declarations, and a
 * flat view keeps that schema simple while still letting the client render
 * "what is declared" beside "what is enforced".
 *
 * @module @deepseek-ai/dsh-api-sandbox-spec-controller/types
 */

/** One session's declared sandbox boundary plus the policy it resolves to. */
export interface SandboxSpecView {
  /** False when the call failed; `error` then says why and the other fields are absent. */
  ok: boolean
  /** User-facing failure text (unknown/cold session, invalid spec, unmounted service). */
  error?: string
  /** The EFFECTIVE file-effect mode (`read-only` / `workspace-write` / `danger-full-access`). */
  mode?: string
  /**
   * The EFFECTIVE writable roots, primary first. This is what the kernel
   * enforces and what the session's runtime-context line reports.
   */
  roots?: string[]
  /** The effective private-temp parent, when one is configured. */
  tempRoot?: string
  /** The session's DECLARED root set (absent = nothing declared: workspace binding + deployment apply). */
  declaredRoots?: string[]
  /** The session's DECLARED temp parent, when one is declared. */
  declaredTempRoot?: string
}
