/**
 * Composer control for the per-session sandbox boundary.
 *
 * Shows the DECLARED root set next to the EFFECTIVE one, because a declaration
 * REPLACES the root set (its first entry takes the primary root's place) — the
 * two differ whenever the declaration narrowed the session, and a human editing
 * this must see which one the kernel actually enforces.
 *
 * v1 notes (deliberate, tracked in CustomGuard/Doc/gui-plan.md §5):
 *  - inline styles rather than a CSS module + theme tokens (styling pass later);
 *  - literal zh/en strings rather than `ctx.locale` dictionaries.
 */

import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'

/** The view shape the host Remote namespace returns (mirrors the controller's `SandboxSpecView`). */
export interface SandboxSpecView {
  ok: boolean
  error?: string
  mode?: string
  roots?: string[]
  tempRoot?: string
  declaredRoots?: string[]
  declaredTempRoot?: string
}

/** Props the slot injects; the bound session is what the two calls address. */
export interface SandboxSpecControlProps {
  sessionId: string
  describe: (sessionId: string) => Promise<SandboxSpecView>
  set: (sessionId: string, spec: { writableRoots?: string[]; tempRoot?: string }) => Promise<SandboxSpecView>
}

/** Render the boundary row: effective + declared roots, an editor, and a reset. */
export function SandboxSpecControl(props: SandboxSpecControlProps) {
  const [view, setView] = useState<SandboxSpecView | undefined>(undefined)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void props.describe(props.sessionId).then((next) => {
      if (live) {
        setView(next)
        setDraft((next.declaredRoots ?? next.roots ?? []).join(';'))
      }
    })
    return () => { live = false }
    // Re-read when the session changes; the calls are session-addressed.
  }, [props.sessionId])

  const submit = (roots: string[]) => {
    setBusy(true)
    void props.set(props.sessionId, { writableRoots: roots })
      .then(setView)
      .finally(() => { setBusy(false) })
  }

  const roots = draft.split(';').map(part => part.trim()).filter(part => part !== '')
  const label: CSSProperties = { fontSize: 11, opacity: 0.7 }
  const value: CSSProperties = { fontSize: 12, fontFamily: 'monospace', wordBreak: 'break-all' }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 6px', maxWidth: 420 }}>
      <div style={label}>沙盒边界 / sandbox boundary</div>
      {view === undefined
        ? <div style={value}>…</div>
        : view.ok
          ? (
              <>
                <div style={value}>生效 effective: roots={JSON.stringify(view.roots ?? [])}{view.tempRoot === undefined ? '' : ` temp=${view.tempRoot}`}</div>
                <div style={value}>声明 declared: {view.declaredRoots === undefined ? '(未声明 / none)' : JSON.stringify(view.declaredRoots)}</div>
              </>
            )
          : <div style={{ ...value, color: '#c0392b' }}>{view.error ?? 'failed'}</div>}
      <input
        aria-label="writable roots"
        placeholder="E:\path\one;E:\path\two（首项=主根 / first = primary）"
        style={{ fontSize: 12, padding: '2px 4px' }}
        value={draft}
        onChange={event => { setDraft(event.target.value) }}
      />
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" disabled={busy || roots.length === 0} onClick={() => { submit(roots) }}>应用 / apply</button>
        <button type="button" disabled={busy} onClick={() => { setDraft(''); submit([]) }}>重置 / reset</button>
      </div>
    </div>
  )
}
