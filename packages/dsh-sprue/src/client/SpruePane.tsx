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
import { SprueViewer, type ViewerLightingMode, type ViewerPick } from './viewer.ts'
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

interface RevEntry {
  rev: number
  at: string | null
  note?: string
  defs: string[]
  addedDefs: string[]
  removedDefs: string[]
}

interface KitboxAsset {
  slug: string
  entryDef?: string
  tags?: string[]
  notes?: string
  bboxMm?: Bbox | null
  updatedAt?: string
}

type StudioMode = 'plan' | 'build' | 'review'

interface WrightHorizon {
  sessionId: string
  rev: number
  phase: string
  linkedScene: string | null
  inFlight: { id: string; summary: string; gate: 'auto' | 'dailies'; since: string } | null
  next: Array<{ id: string; summary: string; gate: 'auto' | 'dailies' }>
  awaitingHuman: { beatId: string; summary: string; receipt?: string; since: string } | null
  blocked: { reason: string; since: string } | null
}

interface WrightSceneResume {
  sceneId: string
  lastSessionId: string
  phase: string
  inFlightSummary: string | null
  nextCount: number
  pendingCount: number
  awaitingHuman: boolean
}

interface WrightState {
  brief: {
    mode: StudioMode
    lockedBy: 'human' | 'auto'
    goal?: string
    scale?: string
  }
  activeScene?: string | null
  activeSessionId?: string | null
  compass?: string
  horizon?: WrightHorizon | null
  sceneResume?: WrightSceneResume | null
}

interface SprueState {
  activeScene?: string
  rev: number
  updatedAt?: string
  hasBuild: boolean
  buildKind: 'glb' | 'stl' | null
  /** (mtimeMs:size) of the active build asset — changes on import without a rev bump (H5). */
  buildStamp?: string | null
  partCount?: number
  parts: SpruePart[]
  totalBboxMm: Bbox | null
  programChars: number
  partsDefined: string[]
  compressMuted?: boolean
  compressionAdvisory?: {
    tier: 'none' | 'mild' | 'moderate' | 'urgent'
    meshCount: number
    muted: boolean
    message: string | null
  }
  provider: { baseUrl: string; model: string } | null
}

type Busy = null | 'generate' | 'build' | 'undo' | 'restore' | 'upload' | 'export' | 'remove' | 'scene' | 'kitbox' | 'wright'
type InfoTab = 'parts' | 'history' | 'kitbox'

// ----------------------------------------------------------------- styling

const C = {
  text: 'var(--dsw-alias-label-primary, inherit)',
  textSecondary: 'var(--dsw-alias-label-secondary, inherit)',
  border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.4))',
  borderStrong: '1px solid var(--dsw-alias-border-selected, var(--dsw-alias-border-l3, currentColor))',
  controlBg: 'var(--dsw-alias-bg-layer-1, transparent)',
  activeBg: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.16))',
  chipBg: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.14))',
  chipBorder: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.45))',
  added: 'var(--dsw-alias-state-success-primary, #1f7a3e)',
  error: 'var(--dsw-alias-state-error-primary, #c62828)',
}

const btnStyle: React.CSSProperties = {
  border: C.border,
  borderRadius: 4,
  padding: '2px 8px',
  fontSize: 11,
  cursor: 'pointer',
  lineHeight: 1.4,
  background: C.controlBg,
  color: C.text,
  whiteSpace: 'nowrap',
}

const inputStyle: React.CSSProperties = {
  background: C.controlBg,
  border: C.border,
  borderRadius: 4,
  color: C.text,
  fontSize: 12,
  padding: '3px 6px',
  minWidth: 0,
  flex: 1,
}

const LAYOUT_RATIOS = [0.7, 0.5, 1.0] as const
const LAYOUT_LABELS = ['70/30', '50/50', 'Full'] as const
const SPRUE_UI_PREFS_KEY = 'wunderkammer.sprue.ui.v1'

interface SprueUiPrefs {
  layoutIdx?: number
  infoTab?: InfoTab
  wireframe?: boolean
  lightMode?: ViewerLightingMode
  shadows?: boolean
  exposureEv?: number
}

function loadSprueUiPrefs(): SprueUiPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(SPRUE_UI_PREFS_KEY)
    if (!raw) return {}
    const p = JSON.parse(raw) as SprueUiPrefs
    return p && typeof p === 'object' ? p : {}
  } catch {
    return {}
  }
}

function saveSprueUiPrefs(prefs: SprueUiPrefs): void {
  try {
    globalThis.localStorage?.setItem(SPRUE_UI_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    /* ignore storage quota / private mode errors */
  }
}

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
  const [revs, setRevs] = useState<RevEntry[]>([])
  const [revCursor, setRevCursor] = useState<number | null>(null)
  const lastSteppedRevRef = useRef<number | null>(null)
  const [kitboxAssets, setKitboxAssets] = useState<KitboxAsset[] | null>(null)
  const [kitboxFilter, setKitboxFilter] = useState('')
  const [wright, setWright] = useState<WrightState | null>(null)
  const initialPrefs = useRef<SprueUiPrefs | null>(null)
  if (initialPrefs.current === null) initialPrefs.current = loadSprueUiPrefs()
  const [infoTab, setInfoTab] = useState<InfoTab>(
    initialPrefs.current.infoTab === 'parts' ||
      initialPrefs.current.infoTab === 'history' ||
      initialPrefs.current.infoTab === 'kitbox'
      ? initialPrefs.current.infoTab
      : 'parts',
  )
  const [busy, setBusy] = useState<Busy>(null)
  const [status, setStatus] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [wireframe, setWireframe] = useState(Boolean(initialPrefs.current.wireframe))
  const [lightMode, setLightMode] = useState<ViewerLightingMode>(
    initialPrefs.current.lightMode === 'auto' ||
      initialPrefs.current.lightMode === 'scene' ||
      initialPrefs.current.lightMode === 'studio'
      ? initialPrefs.current.lightMode
      : 'auto',
  )
  const [shadows, setShadows] = useState(
    typeof initialPrefs.current.shadows === 'boolean' ? initialPrefs.current.shadows : true,
  )
  const [exposureEv, setExposureEv] = useState(
    typeof initialPrefs.current.exposureEv === 'number' && Number.isFinite(initialPrefs.current.exposureEv)
      ? Math.max(-2, Math.min(2, initialPrefs.current.exposureEv))
      : 0,
  )
  // Mirror wireframe into a ref so refreshGlb/poll keep stable identities —
  // toggling wireframe must not tear down and restart the poll interval.
  const wireframeRef = useRef(wireframe)
  useEffect(() => {
    wireframeRef.current = wireframe
  }, [wireframe])
  const [layoutIdx, setLayoutIdx] = useState(() => {
    const idx = initialPrefs.current?.layoutIdx
    return typeof idx === 'number' && idx >= 0 && idx < LAYOUT_RATIOS.length ? idx : 0
  })

  // Persist editor UI settings across tab switches & reloads
  useEffect(() => {
    saveSprueUiPrefs({ layoutIdx, infoTab, wireframe, lightMode, shadows, exposureEv })
  }, [layoutIdx, infoTab, wireframe, lightMode, shadows, exposureEv])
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
    viewer.setLightingMode(lightMode)
    viewer.setShadows(shadows)
    viewer.setExposureEv(exposureEv)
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
    const snapTimer = window.setInterval(async () => {
      const viewer = viewerRef.current
      if (!viewer || !lastSigRef.current || (typeof document !== 'undefined' && document.hidden)) return
      try {
        const res = await fetch('/api/sprue/snapshot/pending', { cache: 'no-store' })
        if (!res.ok) return
        const data = (await res.json()) as { pending?: { id: string; scene: string; size?: number } | null }
        if (!data.pending || !lastSigRef.current.startsWith(`${data.pending.scene}:`)) return
        const image = viewer.renderContactSheet(data.pending.size ?? 448)
        if (image) {
          await fetch('/api/sprue/snapshot/submit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: data.pending.id, image }),
          })
        }
      } catch {
        /* non-fatal */
      }
    }, 600)
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('focus', onWake)
    return () => {
      window.clearInterval(snapTimer)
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
      const res = await fetch('/api/sprue/scenes', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { scenes?: SceneSummary[] }
      if (Array.isArray(data.scenes)) setScenes(data.scenes)
    } catch {
      /* ignore */
    }
  }, [])

  const fetchRevs = useCallback(async () => {
    try {
      const res = await fetch('/api/sprue/revs', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { ok?: boolean; revs?: RevEntry[]; currentRev?: number }
      if (data.ok && Array.isArray(data.revs)) {
        setRevs(data.revs)
        const cur = typeof data.currentRev === 'number' ? data.currentRev : null
        if (cur !== null && cur !== lastSteppedRevRef.current) {
          setRevCursor(cur)
        }
      }
    } catch {
      /* ignore */
    }
  }, [])

  const fetchKitbox = useCallback(async () => {
    try {
      const res = await fetch('/api/kitbox/assets', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { ok?: boolean; assets?: KitboxAsset[] }
      if (data.ok && Array.isArray(data.assets)) {
        setKitboxAssets((prev) => (prev !== null && JSON.stringify(prev) === JSON.stringify(data.assets) ? prev : data.assets!))
      }
    } catch {
      /* fail-open when dsh-kitbox is not installed */
    }
  }, [])

  const fetchWright = useCallback(async () => {
    try {
      const res = await fetch('/api/wright/state', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as {
        ok?: boolean
        brief?: WrightState['brief']
        activeScene?: string | null
        activeSessionId?: string | null
        compass?: string
        horizon?: WrightHorizon | null
        sceneResume?: WrightSceneResume | null
      }
      if (data.ok && data.brief) {
        const next: WrightState = {
          brief: data.brief,
          activeScene: data.activeScene ?? null,
          activeSessionId: data.activeSessionId ?? null,
          compass: data.compass,
          horizon: data.horizon ?? null,
          sceneResume: data.sceneResume ?? null,
        }
        setWright((prev) => (prev !== null && JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      }
    } catch {
      /* fail-open when dsh-wright is not installed */
    }
  }, [])

  useEffect(() => {
    void fetchScenes()
    void fetchRevs()
    void fetchKitbox()
    void fetchWright()
  }, [fetchScenes, fetchRevs, fetchKitbox, fetchWright, state?.activeScene, state?.rev])

  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      void fetchWright()
    }, 6_000)
    return () => clearInterval(id)
  }, [fetchWright])

  useEffect(() => {
    if (infoTab === 'kitbox') void fetchKitbox()
    if (infoTab === 'history') void fetchRevs()
  }, [infoTab, fetchKitbox, fetchRevs])

  const doRestoreRev = useCallback(
    async (targetRev: number) => {
      await runAction(
        'restore',
        async () => {
          const res = await fetch('/api/sprue/restore', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ rev: targetRev }),
          })
          const body = (await res.json()) as { ok?: boolean; error?: string; rev?: number; restoredFrom?: number }
          if (body.ok !== false && typeof body.rev === 'number') {
            lastSteppedRevRef.current = body.rev
            setRevCursor(targetRev)
          }
          return body
        },
        (r) => `restored r${targetRev} → r${r.rev ?? '?'}`,
      )
      await fetchRevs()
    },
    [runAction, fetchRevs],
  )

  const doLoadKitbox = useCallback(
    async (slug: string) => {
      await runAction(
        'kitbox',
        async () => {
          const res = await fetch('/api/kitbox/load', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ slug }),
          })
          return (await res.json()) as { ok?: boolean; error?: string; rev?: number; loadedSlug?: string }
        },
        (r) => `loaded kitbox "${slug}" → r${r.rev ?? '?'}`,
      )
      setSelected(null)
      etagRef.current = ''
      await fetchRevs()
    },
    [runAction, fetchRevs],
  )

  const doSetWrightMode = useCallback(
    async (mode: StudioMode, lockedBy: 'human' | 'auto') => {
      setBusy('wright')
      setError(null)
      try {
        const res = await fetch('/api/wright/mode', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode, lockedBy }),
        })
        const data = (await res.json()) as {
          ok?: boolean
          error?: string
          brief?: WrightState['brief']
          activeScene?: string | null
          compass?: string
        }
        if (data.ok === false) {
          setError(data.error ?? 'failed to update posture')
        } else if (data.brief) {
          setWright((prev) => ({
            ...prev,
            brief: data.brief!,
            activeScene: data.activeScene ?? null,
            compass: data.compass,
          }))
          setStatus(`posture: ${data.brief.mode}${data.brief.lockedBy === 'human' ? ' (pinned)' : ' (auto)'}`)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
      }
    },
    [],
  )

  const doHorizonAction = useCallback(
    async (action: 'approve' | 'resume') => {
      setBusy('wright')
      setError(null)
      try {
        const path = action === 'approve' ? '/api/wright/horizon/approve' : '/api/wright/horizon/resume'
        const res = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sessionId: wright?.activeSessionId ?? undefined,
            scene: wright?.sceneResume?.sceneId ?? state?.activeScene ?? undefined,
          }),
        })
        const data = (await res.json()) as { ok?: boolean; error?: string }
        if (data.ok === false) {
          setError(data.error ?? `horizon ${action} failed`)
        } else {
          setStatus(action === 'approve' ? 'dailies gate approved' : 'resumed scene horizon into active chat')
          await fetchWright()
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(null)
      }
    },
    [fetchWright, state?.activeScene, wright?.activeSessionId, wright?.sceneResume?.sceneId],
  )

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
          if (action === 'clear') {
            const trashedTo = (r as { trashedTo?: string }).trashedTo
            return trashedTo
              ? `cleared scene "${label}" (archived to ${trashedTo})`
              : `cleared scene "${label}"`
          }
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

  const activeRevNum = revCursor ?? state?.rev ?? 0
  const revIdx = revs.findIndex((r) => r.rev === activeRevNum)
  const prevRev = revIdx > 0 ? revs[revIdx - 1] : null
  const nextRev = revIdx >= 0 && revIdx < revs.length - 1 ? revs[revIdx + 1] : null
  const filteredKitbox = (kitboxAssets ?? []).filter((a) => {
    const q = kitboxFilter.trim().toLowerCase()
    if (!q) return true
    return (
      a.slug.toLowerCase().includes(q) ||
      (a.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
      (a.notes ?? '').toLowerCase().includes(q)
    )
  })

  const openInfoTab = (tab: InfoTab) => {
    if (infoTab === tab && showInfo) {
      setInfoTab('parts')
      return
    }
    setInfoTab(tab)
    if (!showInfo) setLayoutIdx(0) // jump from Full → 70/30 so the shelf/history is visible
  }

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
      {/* scene bar: switch / new / save as / clear + live Wright posture pill */}
      <div
        style={{
          display: 'flex',
          gap: 6,
          padding: '6px 8px 4px',
          alignItems: 'center',
          flexWrap: 'wrap',
        }}
      >
        <span style={{ fontSize: 11, color: C.textSecondary }}>Scene:</span>
        <select
          style={{ ...btnStyle, maxWidth: 168 }}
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
          title="Save a named snapshot of the current scene (stays on active scene)"
        >
          Save As
        </button>
        <button
          style={btnStyle}
          disabled={busy !== null}
          onClick={() => {
            if (
              globalThis.confirm?.(
                `Clear scene "${state?.activeScene ?? 'current'}"? The existing scene (including history, reels, skies, and builds) will be moved to recoverable .trash/ and replaced with a fresh empty stage.`,
              )
            ) {
              void doSceneAction('clear')
            }
          }}
          title="Move active scene (history, reels, skies, builds) to recoverable .trash/ and start a fresh empty stage"
        >
          Clear
        </button>
        <button
          style={btnStyle}
          disabled={busy !== null}
          onClick={() => {
            void runAction(
              'scene',
              async () => {
                const res = await fetch('/api/sprue/scene', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ action: 'sweep_cache' }),
                })
                return (await res.json()) as {
                  ok?: boolean
                  error?: string
                  sweptScenes?: number
                  skippedImported?: number
                  freedMb?: number
                }
              },
              (r) => {
                const swept = (r as { sweptScenes?: number }).sweptScenes ?? 0
                const skipped = (r as { skippedImported?: number }).skippedImported ?? 0
                const freedMb = (r as { freedMb?: number }).freedMb ?? 0
                return `cache swept: ${swept} proven-generated inactive scenes · ${freedMb} MB freed${skipped > 0 ? ` · ${skipped} imported/unverified skipped` : ''}`
              },
            )
          }}
          title="Sweep proven-generated build caches from inactive scenes older than 3 days (preserves program.py, revs/, and all imported or unverified meshes)"
        >
          Clean Cache
        </button>
        <button
          style={btnStyle}
          onClick={() => {
            window.open('/api/reel/player?mode=sprue&follow=1', 'wunderkammer-reel-player', 'width=1200,height=760')
          }}
          title="Open dedicated Live Director & Sprue/Reel Watch Window (auto-follows agent)"
        >
          ↗ Watch
        </button>

        {/* Live Wright SceneBrief / Posture pill (Plan | Build | Review + Pinned lock) */}
        {wright && (
          <div
            style={{
              marginLeft: 'auto',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
            }}
            title={wright.compass || wright.brief.goal || 'Wright Studio posture'}
          >
            <div
              style={{
                display: 'inline-flex',
                border: C.border,
                borderRadius: 4,
                overflow: 'hidden',
              }}
            >
              {(['plan', 'build', 'review'] as const).map((m) => {
                const active = wright.brief.mode === m
                return (
                  <button
                    key={m}
                    style={{
                      border: 'none',
                      padding: '2px 6px',
                      fontSize: 10,
                      cursor: 'pointer',
                      textTransform: 'capitalize',
                      background: active ? C.activeBg : 'transparent',
                      color: active ? C.text : C.textSecondary,
                      fontWeight: active ? 600 : 400,
                    }}
                    disabled={busy !== null}
                    onClick={() => void doSetWrightMode(m, 'human')}
                    title={`Pin studio posture to ${m}`}
                  >
                    {m}
                  </button>
                )
              })}
            </div>
            <button
              style={{
                ...btnStyle,
                padding: '2px 6px',
                fontSize: 10,
                border: wright.brief.lockedBy === 'human' ? C.borderStrong : C.border,
                background: wright.brief.lockedBy === 'human' ? C.activeBg : 'transparent',
                color: wright.brief.lockedBy === 'human' ? C.text : C.textSecondary,
              }}
              disabled={busy !== null}
              onClick={() =>
                void doSetWrightMode(
                  wright.brief.mode,
                  wright.brief.lockedBy === 'human' ? 'auto' : 'human',
                )
              }
              title={
                wright.brief.lockedBy === 'human'
                  ? 'Human-pinned: agent cannot override posture (click to release to Auto)'
                  : 'Auto posture: agent may shift posture (click to pin)'
              }
            >
              {wright.brief.lockedBy === 'human' ? '🔒 Pinned' : 'Auto'}
            </button>
          </div>
        )}
      </div>

      {/* Compact Production Horizon Strip (shown only when chat has active horizon or scene has resumable beats) */}
      {(wright?.horizon || wright?.sceneResume) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 8px',
            borderBottom: C.border,
            background: wright.horizon?.awaitingHuman
              ? 'rgba(212, 161, 76, 0.14)'
              : wright.horizon?.blocked
                ? 'rgba(220, 80, 80, 0.12)'
                : 'transparent',
            fontSize: 11,
            flexWrap: 'wrap',
          }}
        >
          {wright.horizon ? (
            <>
              {wright.horizon.phase && (
                <span style={{ fontWeight: 600, opacity: 0.85 }}>{wright.horizon.phase}</span>
              )}
              {wright.horizon.awaitingHuman ? (
                <span>⏸ Dailies: {wright.horizon.awaitingHuman.summary}</span>
              ) : wright.horizon.blocked ? (
                <span>⛔ Blocked: {wright.horizon.blocked.reason}</span>
              ) : wright.horizon.inFlight ? (
                <span>
                  ▶ [{wright.horizon.inFlight.gate}] {wright.horizon.inFlight.summary}
                </span>
              ) : (
                <span style={{ color: C.textSecondary }}>
                  Horizon idle{wright.horizon.next.length > 0 ? ` · ${wright.horizon.next.length} queued` : ''}
                </span>
              )}
              {wright.horizon.next.length > 0 && wright.horizon.inFlight && (
                <span style={{ color: C.textSecondary }}>
                  · Next: {wright.horizon.next.length}
                </span>
              )}
              {wright.horizon.linkedScene && state?.activeScene && wright.horizon.linkedScene !== state.activeScene && (
                <span
                  style={{ color: C.textSecondary, fontSize: 10 }}
                  title={`Horizon linked to "${wright.horizon.linkedScene}" while stage shows "${state.activeScene}"`}
                >
                  (horizon: {wright.horizon.linkedScene})
                </span>
              )}
              {wright.horizon.awaitingHuman && (
                <button
                  style={{ ...btnStyle, marginLeft: 'auto', fontSize: 10, padding: '2px 7px' }}
                  disabled={busy !== null}
                  onClick={() => void doHorizonAction('approve')}
                  title="Approve this dailies beat so the agent may proceed to the next beat"
                >
                  ✓ Approve Dailies
                </button>
              )}
            </>
          ) : (
            wright.sceneResume && (
              <>
                <span style={{ color: C.textSecondary }}>
                  Resume "{wright.sceneResume.sceneId}" horizon ({wright.sceneResume.pendingCount} beat
                  {wright.sceneResume.pendingCount === 1 ? '' : 's'}
                  {wright.sceneResume.awaitingHuman ? ' · dailies' : ''})?
                </span>
                <button
                  style={{ ...btnStyle, marginLeft: 'auto', fontSize: 10, padding: '2px 7px' }}
                  disabled={busy !== null}
                  onClick={() => void doHorizonAction('resume')}
                  title="Adopt unfinished beats from this scene's last chat into the active chat"
                >
                  Resume
                </button>
              </>
            )
          )}
        </div>
      )}

      {/* Escalating Compression Advisory Strip (never auto-runs; user can compress in 1 click or mute to finish slowly) */}
      {state?.compressionAdvisory && state.compressionAdvisory.tier !== 'none' && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 8px',
            borderBottom: C.border,
            background: state.compressionAdvisory.muted ? 'transparent' : 'rgba(212, 161, 76, 0.12)',
            fontSize: 11,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ color: state.compressionAdvisory.muted ? C.textSecondary : 'inherit' }}>
            {state.compressionAdvisory.muted
              ? `${state.compressionAdvisory.meshCount} meshes (slow mode muted)`
              : `⚠ ${state.compressionAdvisory.meshCount} meshes (${state.compressionAdvisory.tier}) — viewport may slow`}
          </span>
          <button
            style={{ ...btnStyle, marginLeft: 'auto', fontSize: 10, padding: '2px 7px' }}
            disabled={busy !== null}
            onClick={() =>
              void runAction(
                'build',
                async () => {
                  const res = await fetch('/api/sprue/compress', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ action: 'apply' }),
                  })
                  return (await res.json()) as { ok?: boolean; error?: string; fromMeshes?: number; toMeshes?: number; elapsedMs?: number }
                },
                (r) => {
                  const x = r as { fromMeshes?: number; toMeshes?: number; elapsedMs?: number }
                  return `compressed static meshes: ${x.fromMeshes ?? '?'} → ${x.toMeshes ?? '?'} (${x.elapsedMs ?? 0} ms; program.py untouched)`
                },
              )
            }
            title="Deterministically merge static non-animated meshes by material (joints & reel actors stay untouched)"
          >
            Compress Static
          </button>
          <button
            style={{ ...btnStyle, fontSize: 10, padding: '2px 7px' }}
            disabled={busy !== null}
            onClick={() =>
              void runAction(
                'scene',
                async () => {
                  const res = await fetch('/api/sprue/compress', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ action: state.compressionAdvisory?.muted ? 'unmute' : 'mute' }),
                  })
                  return (await res.json()) as { ok?: boolean; error?: string; note?: string }
                },
                (r) => (r as { note?: string }).note ?? 'updated compression reminder setting',
              )
            }
            title="Toggle slow-scene compression reminders for this scene"
          >
            {state.compressionAdvisory.muted ? 'Unmute' : 'Mute (finish slow)'}
          </button>
        </div>
      )}

      {/* toolbar: opt-in Dust prompt bar (shown only when draftProvider is configured) */}
      {state?.provider && (
        <div style={{ display: 'flex', gap: 6, padding: '4px 8px 4px' }}>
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
      )}

      {/* toolbar: actions + revision ◀ / ▶ stepper + Kitbox shelf toggle */}
      <div style={{ display: 'flex', gap: 6, padding: '4px 8px 6px', flexWrap: 'wrap', alignItems: 'center' }}>
        <button style={btnStyle} disabled={busy !== null} onClick={doBuild}>
          {busy === 'build' ? 'Building…' : 'Build'}
        </button>

        {/* Revision ◀ / ▶ stepper (5c / F8) */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
          <button
            style={{ ...btnStyle, padding: '2px 6px', opacity: prevRev ? 1 : 0.4 }}
            disabled={busy !== null || !prevRev}
            onClick={() => prevRev && void doRestoreRev(prevRev.rev)}
            title={prevRev ? `Step back to r${prevRev.rev}${prevRev.note ? ` (${prevRev.note})` : ''}` : 'At earliest revision'}
          >
            ◀
          </button>
          <button
            style={{
              ...btnStyle,
              padding: '2px 6px',
              fontFamily: 'monospace',
              background: infoTab === 'history' && showInfo ? C.activeBg : 'transparent',
              border: infoTab === 'history' && showInfo ? C.borderStrong : C.border,
            }}
            disabled={busy !== null}
            onClick={() => openInfoTab('history')}
            title="Toggle revision history & def diffs"
          >
            r{activeRevNum}/{revs.length || state?.rev || 0}
          </button>
          <button
            style={{ ...btnStyle, padding: '2px 6px', opacity: nextRev ? 1 : 0.4 }}
            disabled={busy !== null || !nextRev}
            onClick={() => nextRev && void doRestoreRev(nextRev.rev)}
            title={nextRev ? `Step forward to r${nextRev.rev}${nextRev.note ? ` (${nextRev.note})` : ''}` : 'At latest revision'}
          >
            ▶
          </button>
        </div>

        <button style={btnStyle} disabled={busy !== null} onClick={doUndo} title="Undo last change">
          {busy === 'undo' ? 'Undoing…' : 'Undo'}
        </button>
        <button style={{ ...btnStyle, background: wireframe ? 'rgba(128,128,128,0.25)' : 'transparent' }} onClick={toggleWireframe}>
          Wireframe
        </button>
        <button
          style={btnStyle}
          onClick={() => {
            const next: ViewerLightingMode = lightMode === 'auto' ? 'studio' : lightMode === 'studio' ? 'scene' : 'auto'
            setLightMode(next)
            viewerRef.current?.setLightingMode(next)
          }}
          title="Lighting rig: Auto (honor GLB lights + soft IBL fill) · Studio (calibrated 3-point rig) · Scene (authored GLB lights only)"
        >
          Light: {lightMode}
        </button>
        <button
          style={{ ...btnStyle, background: shadows ? C.activeBg : 'transparent' }}
          onClick={() => {
            const next = !shadows
            setShadows(next)
            viewerRef.current?.setShadows(next)
          }}
          title="Toggle soft shadow maps & ground contact shadow"
        >
          Shadows
        </button>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 1 }} title="Viewer exposure (EV)">
          <button
            style={{ ...btnStyle, padding: '2px 5px' }}
            onClick={() => {
              const next = Math.max(-2.5, +(exposureEv - 0.25).toFixed(2))
              setExposureEv(next)
              viewerRef.current?.setExposureEv(next)
            }}
          >
            −
          </button>
          <button
            style={{ ...btnStyle, padding: '2px 5px', fontFamily: 'monospace' }}
            onClick={() => {
              setExposureEv(0)
              viewerRef.current?.setExposureEv(0)
            }}
            title="Click to reset exposure to 0.0 EV"
          >
            {exposureEv >= 0 ? `+${exposureEv.toFixed(1)}` : exposureEv.toFixed(1)} EV
          </button>
          <button
            style={{ ...btnStyle, padding: '2px 5px' }}
            onClick={() => {
              const next = Math.min(2.5, +(exposureEv + 0.25).toFixed(2))
              setExposureEv(next)
              viewerRef.current?.setExposureEv(next)
            }}
          >
            +
          </button>
        </div>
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
        {kitboxAssets !== null && (
          <button
            style={{
              ...btnStyle,
              background: infoTab === 'kitbox' && showInfo ? C.activeBg : 'transparent',
              border: infoTab === 'kitbox' && showInfo ? C.borderStrong : C.border,
            }}
            onClick={() => openInfoTab('kitbox')}
            title="Toggle Kitbox Musterstücke shelf"
          >
            Kitbox ({kitboxAssets.length})
          </button>
        )}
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
          style={{ ...btnStyle, color: C.error, borderColor: C.error }}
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
              minHeight: 72,
              marginTop: 6,
              overflowY: 'auto',
              border: C.border,
              borderRadius: 6,
              padding: '6px 8px',
              fontSize: 11,
            }}
          >
            {/* Info panel micro-tabs: Parts | History | Kitbox */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                marginBottom: 6,
                paddingBottom: 4,
                borderBottom: C.border,
                flexWrap: 'wrap',
              }}
            >
              {(
                [
                  { id: 'parts', label: `Parts (${state?.parts.length ?? 0})` },
                  { id: 'history', label: `History (${revs.length})` },
                  ...(kitboxAssets !== null ? [{ id: 'kitbox', label: `Kitbox (${kitboxAssets.length})` }] : []),
                ] as Array<{ id: InfoTab; label: string }>
              ).map((tab) => {
                const active = infoTab === tab.id
                return (
                  <button
                    key={tab.id}
                    style={{
                      border: active ? C.borderStrong : '1px solid transparent',
                      borderRadius: 4,
                      padding: '1px 6px',
                      fontSize: 10,
                      cursor: 'pointer',
                      background: active ? C.activeBg : 'transparent',
                      color: active ? C.text : C.textSecondary,
                      fontWeight: active ? 600 : 400,
                    }}
                    onClick={() => setInfoTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                )
              })}
              <span style={{ marginLeft: 'auto', fontSize: 10, color: C.textSecondary }}>
                r{state?.rev ?? 0} · {state?.buildKind ?? 'empty'} · {state?.partsDefined.length ?? 0} defs ·{' '}
                {state?.provider?.model ?? 'direct Sand3D'}
              </span>
            </div>

            {infoTab === 'parts' && (
              <>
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
              </>
            )}

            {infoTab === 'history' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {revs.length === 0 ? (
                  <div style={{ color: C.textSecondary }}>no revisions yet</div>
                ) : (
                  [...revs].reverse().map((r) => {
                    const isActive = r.rev === activeRevNum
                    return (
                      <div
                        key={r.rev}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '3px 5px',
                          borderRadius: 4,
                          background: isActive ? C.activeBg : 'transparent',
                          border: isActive ? C.borderStrong : '1px solid transparent',
                        }}
                      >
                        <span style={{ fontFamily: 'monospace', fontWeight: 600, minWidth: 28 }}>r{r.rev}</span>
                        <span
                          style={{
                            flex: 1,
                            minWidth: 0,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            color: r.note ? C.text : C.textSecondary,
                          }}
                          title={r.note || `${r.defs.length} defs`}
                        >
                          {r.note ?? `${r.defs.length} defs`}
                        </span>
                        {r.addedDefs.length > 0 && (
                          <span style={{ fontFamily: 'monospace', fontSize: 10, color: C.added }} title={`Added: ${r.addedDefs.join(', ')}`}>
                            +{r.addedDefs.join(',')}
                          </span>
                        )}
                        {r.removedDefs.length > 0 && (
                          <span style={{ fontFamily: 'monospace', fontSize: 10, color: C.error }} title={`Removed: ${r.removedDefs.join(', ')}`}>
                            -{r.removedDefs.join(',')}
                          </span>
                        )}
                        <button
                          style={{ ...btnStyle, padding: '1px 6px', fontSize: 10 }}
                          disabled={busy !== null}
                          onClick={() => void doRestoreRev(r.rev)}
                          title={`Restore revision ${r.rev} onto the stage`}
                        >
                          Restore
                        </button>
                      </div>
                    )
                  })
                )}
              </div>
            )}

            {infoTab === 'kitbox' && kitboxAssets !== null && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                  <input
                    style={{ ...inputStyle, fontSize: 11, padding: '2px 6px' }}
                    value={kitboxFilter}
                    placeholder="Filter Musterstücke by slug or tag…"
                    onChange={(e) => setKitboxFilter(e.target.value)}
                  />
                  <button
                    style={{ ...btnStyle, padding: '2px 6px', fontSize: 10 }}
                    onClick={() => void fetchKitbox()}
                    title="Refresh Kitbox shelf"
                  >
                    ↻
                  </button>
                </div>
                {filteredKitbox.length === 0 ? (
                  <div style={{ color: C.textSecondary }}>
                    {kitboxAssets.length === 0 ? 'no saved Kitbox assets yet' : 'no matching assets'}
                  </div>
                ) : (
                  filteredKitbox.map((a) => {
                    const dim = bboxReadout(a.bboxMm ?? null)
                    return (
                      <div
                        key={a.slug}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '3px 5px',
                          borderRadius: 4,
                          border: C.border,
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                            <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{a.slug}</span>
                            {dim && (
                              <span style={{ fontFamily: 'monospace', fontSize: 10, color: C.textSecondary }}>
                                {dim}
                              </span>
                            )}
                            {(a.tags ?? []).map((t) => (
                              <span
                                key={t}
                                style={{
                                  fontSize: 9,
                                  padding: '0 4px',
                                  borderRadius: 3,
                                  background: 'rgba(128,128,128,0.18)',
                                  color: C.textSecondary,
                                }}
                              >
                                {t}
                              </span>
                            ))}
                          </div>
                          {a.notes && (
                            <div
                              style={{
                                fontSize: 10,
                                color: C.textSecondary,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={a.notes}
                            >
                              {a.notes}
                            </div>
                          )}
                        </div>
                        <button
                          style={{
                            ...btnStyle,
                            padding: '2px 7px',
                            fontSize: 10,
                            border: C.borderStrong,
                            background: C.activeBg,
                            color: C.text,
                          }}
                          disabled={busy !== null}
                          onClick={() => void doLoadKitbox(a.slug)}
                          title={`Load "${a.slug}" onto the active stage`}
                        >
                          Load
                        </button>
                      </div>
                    )
                  })
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}