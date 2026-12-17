/**
 * SpruePane — the Sprue stage: Three.js viewer + generate / inspect /
 * reference / export controls. Talks to the host purely over same-origin
 * /api/sprue/* routes (no direct service imports).
 *
 * MVP laws honored:
 * - Click-to-Reference (handover L37): raycast pick → `@part:<name>
 *   @face:<axis>(<coord>=<n>mm)` into the DSH chat composer, with a
 *   clipboard fallback when the composer hook is unavailable.
 * - Layouts 70/30 · 50/50 · Full (handover L36): viewer height ratios with
 *   an info panel (parts, bbox, revision) underneath.
 * - Fail-open: every action reports {ok, error} status; nothing throws into
 *   the React tree.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { SprueViewer, type ViewerPick } from './viewer.ts'
import { bboxReadout, formatPartReference } from '../core/reference.ts'

// ------------------------------------------------------------------- types

interface Bbox {
  min: [number, number, number]
  max: [number, number, number]
}

interface SpruePart {
  name: string
  bboxMm: Bbox
}

interface SceneSummary {
  id: string
  rev: number
  hasBuild: boolean
  updatedAt: string | null
}

interface SprueState {
  activeScene?: string
  rev: number
  updatedAt?: string
  hasBuild: boolean
  buildKind: 'glb' | 'stl' | null
  /** (mtimeMs:size) of the active build asset — changes on import without a rev bump (H5). */
  buildStamp?: string | null
  parts: SpruePart[]
  totalBboxMm: Bbox | null
  programChars: number
  partsDefined: string[]
  provider: { baseUrl: string; model: string } | null
}

type Busy = null | 'generate' | 'build' | 'undo' | 'upload' | 'export' | 'remove' | 'scene'

// ----------------------------------------------------------------- styling

const C = {
  text: 'var(--text-primary, #e8eaed)',
  textSecondary: 'var(--text-secondary, #9aa4b2)',
  border: '1px solid rgba(128,128,128,0.28)',
  chipBg: 'rgba(77,163,255,0.14)',
  chipBorder: '1px solid rgba(77,163,255,0.45)',
  error: '#f28b82',
}

const btnStyle: React.CSSProperties = {
  border: C.border,
  borderRadius: 4,
  padding: '2px 8px',
  fontSize: 11,
  cursor: 'pointer',
  lineHeight: 1.4,
  background: 'transparent',
  color: 'inherit',
  whiteSpace: 'nowrap',
}

const inputStyle: React.CSSProperties = {
  background: 'rgba(128,128,128,0.12)',
  border: C.border,
  borderRadius: 4,
  color: 'inherit',
  fontSize: 12,
  padding: '3px 6px',
  minWidth: 0,
  flex: 1,
}

const LAYOUT_RATIOS = [0.7, 0.5, 1.0] as const
const LAYOUT_LABELS = ['70/30', '50/50', 'Full'] as const

// ------------------------------------------------------- composer insert

/** Insert text into the DSH chat composer; clipboard fallback (galley pattern). */
function insertComposerRefText(text: string): void {
  if (typeof document !== 'undefined') {
    const el = document.querySelector<HTMLElement>('[data-composer-input]')
    if (el) {
      el.focus()
      try {
        if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) {
          return
        }
      } catch {
        /* fall through to value/clipboard fallback */
      }
      if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
        const start = el.selectionStart ?? el.value.length
        const end = el.selectionEnd ?? el.value.length
        const nextVal = el.value.slice(0, start) + text + el.value.slice(end)
        const proto =
          el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
        if (setter) setter.call(el, nextVal)
        else el.value = nextVal
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.setSelectionRange(start + text.length, start + text.length)
        return
      }
    }
  }
  void globalThis.navigator?.clipboard?.writeText?.(text)
}

// ------------------------------------------------------------------- pane

export function SpruePane(): React.JSX.Element {
  const canvasRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<SprueViewer | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const lastSigRef = useRef<string>('')
  const etagRef = useRef<string>('')
  const pollInFlightRef = useRef<boolean>(false)

  const [state, setState] = useState<SprueState | null>(null)
  const [scenes, setScenes] = useState<SceneSummary[]>([])
  const [busy, setBusy] = useState<Busy>(null)
  const [status, setStatus] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [wireframe, setWireframe] = useState(false)
  // Mirror wireframe into a ref so refreshGlb/poll keep stable identities —
  // toggling wireframe must not tear down and restart the poll interval.
  const wireframeRef = useRef(wireframe)
  useEffect(() => {
    wireframeRef.current = wireframe
  }, [wireframe])
  const [layoutIdx, setLayoutIdx] = useState(0)
  // Local Selection Pill (no auto-spam into main DSH chat composer).
  // Users send a ref to chat explicitly via the [→ Chat] button, or edit the
  // selected part inline via Sprue's own prompt bar (M7 contextPart).
  const [selected, setSelected] = useState<{ partName: string; ref: string } | null>(null)

  // ------------------------------------------------------------- viewer

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const viewer = new SprueViewer(el, (pick: ViewerPick | null) => {
      if (!pick || !pick.partName) {
        setSelected(null)
        return
      }
      const ref = formatPartReference(pick)
      setSelected(ref ? { partName: pick.partName, ref } : null)
    })
    viewerRef.current = viewer
    return () => {
      viewerRef.current = null
      viewer.dispose()
    }
  }, [])

  const refreshAsset = useCallback(async (kind: 'glb' | 'stl', sig: string): Promise<boolean> => {
    const viewer = viewerRef.current
    if (!viewer) return false
    try {
      const base = kind === 'glb' ? '/api/sprue/glb' : '/api/sprue/asset'
      const res = await fetch(`${base}?v=${encodeURIComponent(sig)}`, { cache: 'no-store' })
      if (!res.ok) return false
      const buf = await res.arrayBuffer()
      if (kind === 'glb') await viewer.loadGlb(buf)
      else viewer.loadStl(buf)
      viewer.setWireframe(wireframeRef.current)
      return true
    } catch (err) {
      console.warn('[dsh-sprue] refreshAsset failed; will retry on next poll:', err)
      return false
    }
  }, [])

  const poll = useCallback(async () => {
    // Pause polling while the tab is hidden or a prior poll is still in flight —
    // prevents overlapping /api/sprue/state requests from piling up on the host.
    if (typeof document !== 'undefined' && document.hidden) return
    if (pollInFlightRef.current) return
    pollInFlightRef.current = true
    try {
      const headers: Record<string, string> = {}
      if (etagRef.current) headers['if-none-match'] = etagRef.current
      const res = await fetch('/api/sprue/state', { headers, cache: 'no-store' })
      if (res.status === 304) return
      if (!res.ok) return
      const nextEtag = res.headers.get('etag')
      const next = (await res.json()) as SprueState
      // Skip the re-render when nothing changed: hand back the previous object
      // identity so React bails out. An unconditional setState here would
      // re-render the whole pane every 2s forever.
      setState((prev) => (prev !== null && JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      // Reload key includes activeScene + buildStamp (H5): scene switches or
      // sprue_import swaps refresh the viewer even when rev does not bump.
      const sig = `${next.activeScene ?? 'current'}:${next.rev}:${next.buildKind}:${next.buildStamp ?? ''}`
      if (sig !== lastSigRef.current) {
        if (next.buildKind === 'glb' || next.buildKind === 'stl') {
          const ok = await refreshAsset(next.buildKind, sig)
          if (ok) {
            lastSigRef.current = sig
            if (nextEtag) etagRef.current = nextEtag
          } else {
            // Do not cache the ETag when asset fetch/parse failed — next poll retries.
            etagRef.current = ''
          }
          return
        }
        lastSigRef.current = sig
        if (viewerRef.current?.stageKind() !== null) {
          viewerRef.current?.clearStage()
        }
      }
      if (nextEtag) etagRef.current = nextEtag
    } catch {
      /* host unreachable — keep last known state */
    } finally {
      pollInFlightRef.current = false
    }
  }, [refreshAsset])

  useEffect(() => {
    void poll()
    const id = setInterval(() => void poll(), 2_000)
    return () => clearInterval(id)
  }, [poll])

  // Catch up immediately when the tab becomes visible or window regains focus,
  // instead of waiting up to 2s for the next interval tick.
  useEffect(() => {
    const onWake = () => {
      if (!document.hidden) void poll()
    }
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('focus', onWake)
    return () => {
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('focus', onWake)
    }
  }, [poll])

  // ------------------------------------------------------------- actions

  const runAction = useCallback(
    async (kind: Exclude<Busy, null>, fn: () => Promise<{ ok?: boolean; error?: string; rev?: number; stage?: string }>, okMsg: (r: Awaited<ReturnType<typeof fn>>) => string) => {
      setBusy(kind)
      setError(null)
      setStatus('')
      try {
        const r = await fn()
        if (r && r.ok === false) {
          setError(r.error ?? `failed (${r.stage ?? 'unknown'})`)
        } else {
          setStatus(okMsg(r))
        }
        await poll()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
      }
    },
    [poll],
  )

  const doGenerate = useCallback(
    (useSelectedPart = false) => {
      const text = prompt.trim()
      if (!text) {
        setError(useSelectedPart && selected ? `describe the change for ${selected.partName}` : 'describe the model first')
        return
      }
      const payload =
        useSelectedPart && selected
          ? { prompt: text, contextPart: selected.partName, editInstruction: selected.ref }
          : { prompt: text }
      void runAction(
        'generate',
        () =>
          fetch('/api/sprue/generate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          }).then((r) => r.json()),
        (r) =>
          useSelectedPart && selected
            ? `updated ${selected.partName} → rev ${r.rev ?? '?'}`
            : `drafted rev ${r.rev ?? '?'}`,
      )
    },
    [prompt, runAction, selected],
  )

  const sendSelectionToChat = useCallback(() => {
    if (!selected) return
    insertComposerRefText(`${selected.ref} `)
    setStatus(`sent ${selected.partName} ref to chat`)
  }, [selected])

  const clearSelection = useCallback(() => {
    setSelected(null)
    viewerRef.current?.highlight(null)
  }, [])

  const doBuild = useCallback(() => {
    void runAction(
      'build',
      () => fetch('/api/sprue/build', { method: 'POST' }).then((r) => r.json()),
      (r) => `built rev ${r.rev ?? '?'}`,
    )
  }, [runAction])

  const doUndo = useCallback(() => {
    void runAction(
      'undo',
      () => fetch('/api/sprue/undo', { method: 'POST' }).then((r) => r.json()),
      (r) => `undone → rev ${r.rev ?? '?'}`,
    )
  }, [runAction])

  const doRemove = useCallback(() => {
    const ok =
      typeof globalThis.confirm === 'function'
        ? globalThis.confirm(
            'Delete the current model? Program, revision history, build and stills are permanently removed.',
          )
        : true
    if (!ok) return
    void runAction(
      'remove',
      () => fetch('/api/sprue/model', { method: 'DELETE' }).then((r) => r.json()),
      (r) => `deleted model (was rev ${r.rev ?? '?'})`,
    )
  }, [runAction])

  const doExport = useCallback(
    async (format: string) => {
      setBusy('export')
      setError(null)
      try {
        const res = await fetch(`/api/sprue/export?format=${encodeURIComponent(format)}&name=model`)
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null
          throw new Error(body?.error ?? `export failed (${res.status})`)
        }
        const blob = await res.blob()
        const disp = res.headers.get('content-disposition') ?? ''
        const match = /filename="([^"]+)"/.exec(disp)
        const filename = match?.[1] ?? `sprue-export.${format}`
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = filename
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 5_000)
        setStatus(`exported ${filename}`)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
      }
    },
    [],
  )

  const onUploadFile = useCallback(
    async (file: File) => {
      setBusy('upload')
      setError(null)
      try {
        const buf = await file.arrayBuffer()
        const lower = file.name.toLowerCase()
        const viewer = viewerRef.current
        if (lower.endsWith('.glb') && viewer) await viewer.loadGlb(buf)
        else if (lower.endsWith('.stl') && viewer) viewer.loadStl(buf)
        else throw new Error('upload .glb or .stl only')
        const res = await fetch(`/api/sprue/upload?name=${encodeURIComponent(file.name)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: buf,
        })
        const r = (await res.json()) as { ok?: boolean; error?: string }
        if (r.ok === false) throw new Error(r.error ?? 'upload failed')
        setStatus(`imported ${file.name}`)
        await poll()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
        if (fileRef.current) fileRef.current.value = ''
      }
    },
    [poll],
  )

  const fetchScenes = useCallback(async () => {
    try {
      const res = await fetch('/api/sprue/scenes')
      if (!res.ok) return
      const data = (await res.json()) as { scenes?: SceneSummary[] }
      if (Array.isArray(data.scenes)) setScenes(data.scenes)
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void fetchScenes()
  }, [fetchScenes, state?.activeScene, state?.rev])

  const doSceneAction = useCallback(
    async (action: 'new' | 'switch' | 'save_as' | 'clear', scene?: string) => {
      await runAction(
        'scene',
        async () => {
          const res = await fetch('/api/sprue/scene', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action, ...(scene ? { scene } : {}) }),
          })
          return (await res.json()) as { ok?: boolean; error?: string; activeScene?: string }
        },
        (r) => {
          const label = (r as { activeScene?: string }).activeScene ?? scene ?? state?.activeScene ?? 'current'
          if (action === 'clear') return `cleared scene "${label}"`
          if (action === 'new') return `new scene "${label}"`
          if (action === 'save_as') return `saved as "${label}"`
          return `switched to "${label}"`
        },
      )
      setSelected(null)
      etagRef.current = ''
      await fetchScenes()
      await poll()
    },
    [runAction, fetchScenes, poll, state?.activeScene],
  )

  const toggleWireframe = useCallback(() => {
    setWireframe((w) => {
      viewerRef.current?.setWireframe(!w)
      return !w
    })
  }, [])

  // ---------------------------------------------------------------- view

  const ratio = LAYOUT_RATIOS[layoutIdx]
  const showInfo = ratio < 1.0
  const readout = bboxReadout(state?.totalBboxMm ?? null)
  const statusLine = error ?? status
  const statusColor = error ? C.error : C.textSecondary

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        color: C.text,
        fontSize: 12,
      }}
    >
      {/* scene bar: switch / new / save as / clear */}
      <div
        style={{
          display: 'flex',
          gap: 6,
          padding: '6px 8px 0',
          alignItems: 'center',
          flexWrap: 'wrap',
        }}
      >
        <span style={{ fontSize: 11, color: C.textSecondary }}>Scene:</span>
        <select
          style={{ ...btnStyle, maxWidth: 180, background: 'rgba(128,128,128,0.12)' }}
          value={state?.activeScene ?? 'current'}
          disabled={busy !== null}
          onChange={(e) => {
            const target = e.target.value
            if (target && target !== (state?.activeScene ?? 'current')) {
              void doSceneAction('switch', target)
            }
          }}
          title="Switch active workbench scene"
        >
          {(scenes.length > 0 ? scenes : [{ id: state?.activeScene ?? 'current', rev: state?.rev ?? 0, hasBuild: Boolean(state?.hasBuild), updatedAt: null }]).map((s) => (
            <option key={s.id} value={s.id}>
              {s.id} (r{s.rev})
            </option>
          ))}
        </select>
        <button
          style={btnStyle}
          disabled={busy !== null}
          onClick={() => {
            const name = globalThis.prompt?.('New scene name (letters, digits, _, -):', '')
            if (name && name.trim()) void doSceneAction('new', name.trim())
          }}
          title="Create a fresh empty scene"
        >
          + New
        </button>
        <button
          style={btnStyle}
          disabled={busy !== null || !state?.programChars}
          onClick={() => {
            const name = globalThis.prompt?.('Save current scene as (slug):', `${state?.activeScene ?? 'scene'}_copy`)
            if (name && name.trim()) void doSceneAction('save_as', name.trim())
          }}
          title="Save a named snapshot of the current scene"
        >
          Save As
        </button>
        <button
          style={btnStyle}
          disabled={busy !== null}
          onClick={() => {
            if (globalThis.confirm?.(`Clear scene "${state?.activeScene ?? 'current'}"? This empties the stage.`)) {
              void doSceneAction('clear')
            }
          }}
          title="Clear the active scene stage"
        >
          Clear
        </button>
      </div>

      {/* toolbar: prompt + generate / inline contextPart edit */}
      <div style={{ display: 'flex', gap: 6, padding: '8px 8px 4px' }}>
        <input
          style={inputStyle}
          value={prompt}
          placeholder={
            selected ? `Edit "${selected.partName}" (or click New)…` : 'Describe the model (mm, z-up)…'
          }
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') doGenerate(Boolean(selected))
          }}
        />
        {selected ? (
          <>
            <button
              style={{ ...btnStyle, opacity: busy ? 0.5 : 1 }}
              disabled={busy !== null}
              onClick={() => doGenerate(true)}
              title={`Re-draft only "${selected.partName}" via M7 contextPart`}
            >
              {busy === 'generate' ? 'Drafting…' : 'Edit Part'}
            </button>
            <button
              style={{ ...btnStyle, opacity: busy ? 0.5 : 1 }}
              disabled={busy !== null}
              onClick={() => doGenerate(false)}
              title="Draft a brand-new model from scratch"
            >
              New
            </button>
          </>
        ) : (
          <button
            style={{ ...btnStyle, opacity: busy ? 0.5 : 1 }}
            disabled={busy !== null}
            onClick={() => doGenerate(false)}
          >
            {busy === 'generate' ? 'Drafting…' : 'Generate'}
          </button>
        )}
      </div>

      {/* toolbar: actions */}
      <div style={{ display: 'flex', gap: 6, padding: '0 8px 6px', flexWrap: 'wrap', alignItems: 'center' }}>
        <button style={btnStyle} disabled={busy !== null} onClick={doBuild}>
          {busy === 'build' ? 'Building…' : 'Build'}
        </button>
        <button style={btnStyle} disabled={busy !== null} onClick={doUndo}>
          {busy === 'undo' ? 'Undoing…' : 'Undo'}
        </button>
        <button style={{ ...btnStyle, background: wireframe ? 'rgba(128,128,128,0.25)' : 'transparent' }} onClick={toggleWireframe}>
          Wireframe
        </button>
        <button
          style={btnStyle}
          onClick={() => viewerRef.current?.resetView()}
          title="Re-frame the camera on the model (revision rebuilds keep your angle until you press this)"
        >
          Reset View
        </button>
        <button
          style={btnStyle}
          onClick={() => setLayoutIdx((i) => (i + 1) % LAYOUT_RATIOS.length)}
          title="Viewer layout: 70/30 · 50/50 · Full"
        >
          {LAYOUT_LABELS[layoutIdx]}
        </button>
        <button style={btnStyle} disabled={busy !== null} onClick={() => fileRef.current?.click()}>
          {busy === 'upload' ? 'Importing…' : 'Upload'}
        </button>
        <select
          style={{ ...btnStyle, background: 'transparent' }}
          value=""
          disabled={busy !== null}
          onChange={(e) => {
            if (e.target.value) void doExport(e.target.value)
          }}
        >
          <option value="">Export…</option>
          <option value="glb">.glb</option>
          <option value="stl">.stl</option>
          <option value="obj">.obj</option>
          <option value="png">.png views</option>
        </select>
        <button
          style={{ ...btnStyle, color: '#f28b82', borderColor: 'rgba(242, 139, 130, 0.45)' }}
          disabled={busy !== null}
          onClick={doRemove}
          title="Delete the current model — program, revisions, build and stills (irreversible)"
        >
          {busy === 'remove' ? 'Deleting…' : 'Delete'}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".glb,.stl"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void onUploadFile(f)
          }}
        />
      </div>

      {/* status + local Selection Pill (zero auto-spam into main chat) */}
      <div
        style={{
          padding: '0 8px 6px',
          fontSize: 11,
          color: statusColor,
          minHeight: 16,
          display: 'flex',
          gap: 6,
          alignItems: 'center',
          flexWrap: 'wrap',
        }}
      >
        {busy !== null && <span>working…</span>}
        {statusLine && <span>{statusLine}</span>}
        {selected && (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              background: C.chipBg,
              border: C.chipBorder,
              borderRadius: 4,
              padding: '1px 5px',
              fontSize: 10,
              fontFamily: 'monospace',
              color: C.text,
            }}
          >
            <span
              style={{ cursor: 'pointer' }}
              title="Click to copy reference"
              onClick={() => void globalThis.navigator?.clipboard?.writeText?.(selected.ref)}
            >
              {selected.ref}
            </span>
            <button
              style={{
                border: C.border,
                borderRadius: 3,
                background: 'transparent',
                color: C.text,
                fontSize: 10,
                padding: '0 4px',
                cursor: 'pointer',
              }}
              title="Insert this reference into the main chat composer"
              onClick={sendSelectionToChat}
            >
              → Chat
            </button>
            <button
              style={{
                border: 'none',
                background: 'transparent',
                color: C.textSecondary,
                fontSize: 10,
                padding: '0 2px',
                cursor: 'pointer',
              }}
              title="Clear selection"
              onClick={clearSelection}
            >
              ✕
            </button>
          </span>
        )}
      </div>

      {/* viewer + info panel */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: '0 8px 8px' }}>
        <div
          style={{
            flex: `${ratio} 1 0%`,
            minHeight: 120,
            position: 'relative',
            borderRadius: 6,
            overflow: 'hidden',
            border: C.border,
            opacity: busy !== null ? 0.55 : 1,
            transition: 'opacity 300ms ease',
          }}
        >
          <div ref={canvasRef} style={{ position: 'absolute', inset: 0 }} />
          {state && !state.hasBuild && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                padding: 16,
                color: C.textSecondary,
                fontSize: 12,
                pointerEvents: 'none',
              }}
            >
              No build yet — generate from a prompt, or upload a .glb/.stl mesh.
            </div>
          )}
          {readout && (
            <div
              style={{
                position: 'absolute',
                top: 6,
                left: 8,
                fontSize: 10,
                fontFamily: 'monospace',
                color: '#e8eaed',
                background: 'rgba(20,23,28,0.72)',
                borderRadius: 4,
                padding: '2px 6px',
                pointerEvents: 'none',
              }}
            >
              {readout}
            </div>
          )}
        </div>

        {showInfo && (
          <div
            style={{
              flex: `${1 - ratio} 1 0%`,
              minHeight: 64,
              marginTop: 6,
              overflowY: 'auto',
              border: C.border,
              borderRadius: 6,
              padding: '6px 8px',
              fontSize: 11,
            }}
          >
            <div style={{ color: C.textSecondary, marginBottom: 4 }}>
              rev {state?.rev ?? 0} · {state?.buildKind ?? 'no build'} · {state?.partsDefined.length ?? 0} defs ·{' '}
              {state?.provider?.model ?? 'direct Sand3D'}
            </div>
            {(state?.parts.length ?? 0) === 0 ? (
              <div style={{ color: C.textSecondary }}>
                {state?.buildKind === 'stl' ? 'imported mesh (no named parts)' : 'no parts yet'}
              </div>
            ) : (
              <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                <tbody>
                  {(state?.parts ?? []).map((p) => {
                    const b = p.bboxMm
                    const w = b.max[0] - b.min[0]
                    const d = b.max[1] - b.min[1]
                    const h = b.max[2] - b.min[2]
                    const isSelected = selected?.partName === p.name
                    return (
                      <tr
                        key={p.name}
                        style={{
                          cursor: 'pointer',
                          background: isSelected ? C.chipBg : 'transparent',
                        }}
                        onClick={() => {
                          viewerRef.current?.highlightByName(p.name)
                          setSelected({ partName: p.name, ref: `@part:${p.name}` })
                        }}
                        title="Click to select & highlight in the stage"
                      >
                        <td style={{ padding: '2px 8px 2px 0', fontFamily: 'monospace', fontSize: 11 }}>{p.name}</td>
                        <td style={{ padding: '2px 0', color: C.textSecondary, fontFamily: 'monospace', fontSize: 10 }}>
                          {w.toFixed(0)}×{d.toFixed(0)}×{h.toFixed(0)} mm
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  )
}