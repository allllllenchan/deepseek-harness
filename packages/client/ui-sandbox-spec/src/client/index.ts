/**
 * Sandbox-boundary plugin, browser half — one composer control over the
 * `sandboxSpec` Remote namespace.
 *
 * Why a client control at all: `/sandbox` (the CustomGuard plugin) already lets
 * a human change the boundary, but it is a typed command. This surface makes
 * the same state visible and editable where the boundary is felt, and it reads
 * what the KERNEL will enforce (the host resolves the spec) rather than
 * re-deriving it here.
 *
 * The namespace is write-restricted to humans by construction: the host stamps
 * `source: 'user'` on every call through it, and no tool registers the
 * namespace, so nothing the model can call can widen a session.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the generated `ctx.remote.sandboxSpec` namespace types.
import type {} from '@deepseek-ai/dsh-api-sandbox-spec-controller/remote'
// Type-only: pulls the slots Context merge (`ctx.slots`).
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { SandboxSpecControl } from './SandboxSpecControl.tsx'
import type { SandboxSpecControlProps, SandboxSpecView } from './SandboxSpecControl.tsx'

/** Browser plugin name. */
export const name = 'ui-sandbox-spec'

/** Required services: the slot registry plus the one Remote namespace this control owns. */
export const inject = ['slots', 'remote', 'remote.sandboxSpec']

/** The composer dock the permission picker also occupies, with our own id and order. */
const SLOT = 'conversation.input.permission'

/** Failure text for a rejected Remote envelope (transport level, not the domain `ok`). */
function transportError(error: { code: string; message: string }): SandboxSpecView {
  return { ok: false, error: `${error.code}: ${error.message}` }
}

/**
 * Register the composer control for the per-session sandbox boundary.
 * @param ctx - browser context carrying slots and the Remote namespace.
 */
export function apply(ctx: ClientContext): void {
  ctx.slots.inject(SLOT, () => ctx.slots.register({
    name: SLOT,
    id: 'sandbox-spec',
    // After the permission picker (which the projection marks active); this row
    // is the wider, session-scoped boundary rather than the mode preset.
    order: 10,
    inject: (sessionId: SessionId): SandboxSpecControlProps => ({
      sessionId: String(sessionId),
      describe: async (id: string) => {
        const result = await ctx.remote.sandboxSpec.describe(id)
        return result.ok ? result.value : transportError(result.error)
      },
      set: async (id: string, spec: { writableRoots?: string[]; tempRoot?: string }) => {
        const result = await ctx.remote.sandboxSpec.set(id, spec)
        return result.ok ? result.value : transportError(result.error)
      },
    }),
  }, SandboxSpecControl))
}
