/**
 * Host Remote owner for the PER-SESSION sandbox boundary (`SandboxSpec`) over
 * the sandbox-policy seam. One namespace: `sandboxSpec`.
 *
 * The authorization itself lives in `@deepseek-ai/dsh-sandbox-policy` (the
 * log-only `sandbox/spec` event, its projection, and `resolve()`); this service
 * is only the transport that lets the WEB CLIENT read and change that state.
 * Two properties make it the sanctioned "a human did it" path:
 *
 *  - **No tool registers it.** The agent reaches the host through tools only,
 *    so the boundary stays unreachable from the model side; the client's
 *    `ctx.remote.sandboxSpec.*` is the only caller.
 *  - **Every write stamps `source: 'user'`.** That is the marker the projection
 *    accepts as a supersede (`SessionSpecSource`); a `'spawn'`-sourced write
 *    after the baseline is inert, so this cannot be used to widen a session
 *    from anywhere but a human action.
 *
 * v1 returns a FLAT result object (`ok` + optional fields) instead of throwing
 * `RemoteError`: the failure cases here are ordinary user-facing conditions
 * (unknown/cold session, invalid spec) that the client renders as text, and
 * classifying them in the closed `RemoteErrorDetailsMap` is a follow-up rather
 * than a reason to invent codes now.
 *
 * @module @deepseek-ai/dsh-api-sandbox-spec-controller
 */

import { Context } from '@deepseek-ai/cordis'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionSandboxSpec } from '@deepseek-ai/dsh-sandbox-policy'
import type { Session } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { SandboxSpecView } from './types.ts'

export type * from './types.ts'

// NOTE: this service deliberately does NOT merge `sandboxSpecController` into
// the Context interface. The catalog gate treats a Context merge as a promise
// that the service is renderable in the subsystems catalog (or documented in a
// README-named exemption), and nothing needs `ctx.sandboxSpecController`:
// consumers reach it as the `sandboxSpec` Remote namespace from the client, and
// the host-side owner is the generated `@deepseek-ai/dsh-api-sandbox-spec-controller/remote`
// contribution that this package exports.

/** The live-session lookup this service needs (the core session store). */
interface SessionLookup {
  get(id: string): Session | undefined
}

/**
 * Host service backing the generated `ctx.remote.sandboxSpec` namespace.
 * Reads report the declared spec and the EFFECTIVE policy (so the client can
 * show "what I set" next to "what is enforced"); writes declare a new spec for
 * one session with `source: 'user'`.
 */
export class SandboxSpecController extends TypertRemoteService {
  /**
   * @param ctx - Host context carrying the sandbox policy and session store.
   */
  constructor(ctx: Context) {
    super(ctx, 'sandboxSpecController', { namespace: 'sandboxSpec' })
  }

  /**
   * Read one session's declared boundary and the policy it resolves to.
   * @param sessionId - the session to describe.
   * @returns the view, or a failure object naming the reason.
   */
  @Remote
  describe(sessionId: string): SandboxSpecView {
    const resolved = this.resolve(sessionId)
    return resolved.ok ? view(resolved.session, resolved.policy) : { ok: false, error: resolved.error }
  }

  /**
   * Declare the session's sandbox boundary as a HUMAN action (`source: 'user'`),
   * which is the only source the projection accepts after the baseline. The
   * caller passes the COMPLETE spec: `writableRoots` replaces the root set (its
   * first entry takes the primary root's place, so a subdirectory narrows the
   * session) and `tempRoot` must lie outside every root.
   * @param sessionId - the session to bind.
   * @param spec - the complete spec to declare.
   * @returns the view after the write, or a failure object naming the reason.
   */
  @Remote
  set(sessionId: string, spec: SessionSandboxSpec): SandboxSpecView {
    const resolved = this.resolve(sessionId)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    try {
      resolved.policy.setSessionSpec(resolved.session, spec, 'user')
    } catch (error) {
      // The policy validates shape + absolute paths before appending anything,
      // so a rejection here left the previous boundary in force.
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    return view(resolved.session, resolved.policy)
  }

  /** Resolve the live session plus the policy service, or the reason they are unusable. */
  private resolve(sessionId: string): ResolvedSandboxTarget {
    const policy = this.ctx.get('sandboxPolicy')
    if (policy === undefined) {
      return { ok: false, error: 'the sandbox policy service is not mounted in this deployment' }
    }
    const sessions = this.ctx.get('sessions') as SessionLookup | undefined
    if (sessions === undefined) {
      return { ok: false, error: 'the session store is not mounted in this deployment' }
    }
    const session = sessions.get(sessionId)
    if (session === undefined) {
      // A cold (not resumed) session has no in-memory log to append to; changing
      // its boundary would need a resume, which this surface deliberately does
      // not trigger on the user's behalf.
      return { ok: false, error: `session ${JSON.stringify(sessionId)} is not live in this process (open it first)` }
    }
    return { ok: true, session, policy }
  }
}

/**
 * A live session plus the policy service, or the user-facing reason it cannot
 * be used. The literal `ok` discriminator is what lets callers narrow; a
 * `SandboxSpecView` union member would not narrow because its `error` is
 * optional.
 */
type ResolvedSandboxTarget =
  | { readonly ok: true; readonly session: Session; readonly policy: SandboxPolicyService }
  | { readonly ok: false; readonly error: string }

/** Project one session's declared spec + effective policy into the wire view. */
function view(session: Session, policy: SandboxPolicyService): SandboxSpecView {
  const declared = policy.specOf(session) ?? {}
  const effective: SandboxExecutionPolicy = policy.resolve({ session })
  const roots = [effective.workspaceRoot, ...(effective.extraWritableRoots ?? [])]
  return {
    ok: true,
    mode: effective.mode,
    roots,
    ...effective.tempRoot === undefined ? {} : { tempRoot: effective.tempRoot },
    ...declared.writableRoots === undefined ? {} : { declaredRoots: [...declared.writableRoots] },
    ...declared.tempRoot === undefined ? {} : { declaredTempRoot: declared.tempRoot },
  }
}

export default SandboxSpecController
