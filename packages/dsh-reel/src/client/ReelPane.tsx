/**
 * ReelPane — dedicated 'The Reel' right-sidebar tab for Wunderkammer Studio.
 *
 * Features:
 * - Header: active scene badge, Reel switcher (idle / trailer / + New),
 *   Free Orbit | Director Cut toggle, and ↗ Pop out side window button.
 * - Live 60 FPS Three.js ReelStage viewport.
 * - Slim transport bar: Play/Pause, timecode, scrubber, Loop, speed, shot pills.
 * - Collapsible Cues & Shots drawer (mute / delete) + 1-click 10 ms Check linter.
 */
import * as React from 'react'
import {
  round1,
  type CameraMode,
  type ReelBackgroundPreset,
  type ReelBackgroundSpec,
  type ReelCheckReport,
  type ReelExportJob,
  type ReelExportPreset,
  type ReelExportQuality,
  type ReelSpec,
  type ReelStatePayload,
} from '../shared/types.ts'
import { REEL_BACKGROUND_PRESETS, REEL_BACKGROUND_PRESET_LIST, resolveBackgroundSpec } from '../core/background.ts'
import { resolveShotWindow } from '../core/camera.ts'
import { computeSafeFrameGuide } from '../core/safe-frame.ts'
import { getActiveTextCardsAt } from '../core/text-cards.ts'
import { ReelStage } from './stage.ts'

function insertReelNoteIntoComposer(text: string): boolean {
  try {
    const el = document.querySelector<HTMLElement>('[data-composer-input]')
    if (el) {
      el.focus()
      if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
        const start = el.selectionStart ?? el.value.length
        const end = el.selectionEnd ?? el.value.length
        el.value = el.value.slice(0, start) + text + el.value.slice(end)
        el.selectionStart = el.selectionEnd = start + text.length
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      }
      if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) {
        return true
      }
    }
  } catch {
    /* fallback to clipboard */
  }
  void navigator.clipboard?.writeText(text).catch(() => undefined)
  return false
}

const SPEEDS = [0.5, 1, 2] as const
const TICK_MODES: Array<{ label: string; fps: number | null }> = [
  { label: 'Smooth', fps: null },
  { label: '12 fps', fps: 12 },
  { label: '8 fps', fps: 8 },
  { label: '6 fps', fps: 6 },
]

const s: Record<string, React.CSSProperties> = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    width: '100%',
    background: 'var(--dsw-alias-bg-base, #17181c)',
    color: 'var(--dsw-alias-label-primary, inherit)',
    fontSize: 12,
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '6px 8px',
    borderBottom: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.35))',
    background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.08))',
    flexWrap: 'wrap',
  },
  badge: {
    fontSize: 11,
    padding: '2px 6px',
    borderRadius: 4,
    background: 'rgba(212, 161, 76, 0.18)',
    color: 'var(--dsw-accent, #b07d24)',
    fontWeight: 600,
    maxWidth: 120,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  select: {
    fontSize: 11,
    padding: '2px 6px',
    borderRadius: 4,
    border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.4))',
    background: 'var(--dsw-alias-bg-base, transparent)',
    color: 'var(--dsw-alias-label-primary, inherit)',
  },
  btn: {
    fontSize: 11,
    padding: '3px 7px',
    borderRadius: 4,
    border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.4))',
    background: 'var(--dsw-alias-bg-layer-1, transparent)',
    color: 'var(--dsw-alias-label-primary, inherit)',
    cursor: 'pointer',
  },
  btnActive: {
    fontSize: 11,
    padding: '3px 7px',
    borderRadius: 4,
    border: '1px solid var(--dsw-accent, #b07d24)',
    background: 'rgba(212, 161, 76, 0.22)',
    color: 'var(--dsw-alias-label-primary, inherit)',
    cursor: 'pointer',
    fontWeight: 600,
  },
  stageWrap: {
    position: 'relative',
    flex: '1 1 0',
    minHeight: 200,
    background: '#14171c',
    overflow: 'hidden',
  },
  hudPill: {
    position: 'absolute',
    top: 8,
    left: 8,
    padding: '3px 8px',
    borderRadius: 999,
    background: 'rgba(20, 23, 28, 0.78)',
    border: '1px solid rgba(255,255,255,0.12)',
    fontSize: 11,
    pointerEvents: 'none',
    color: '#e8e2d5',
  },
  emptyOverlay: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    color: '#9aa3b2',
    textAlign: 'center',
    padding: 16,
    pointerEvents: 'none',
  },
  transport: {
    display: 'flex',
    flexDirection: 'column',
    gap: 5,
    padding: '6px 8px',
    borderTop: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.35))',
    background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.08))',
    color: 'var(--dsw-alias-label-primary, inherit)',
  },
  transportRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
  },
  scrubber: {
    flex: 1,
    accentColor: '#d4a14c',
    cursor: 'pointer',
  },
  timecode: {
    fontVariantNumeric: 'tabular-nums',
    fontSize: 11,
    minWidth: 74,
    textAlign: 'right',
    opacity: 0.85,
  },
  shotStrip: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    overflowX: 'auto',
    paddingBottom: 2,
  },
  drawer: {
    maxHeight: 200,
    overflowY: 'auto',
    borderTop: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.35))',
    padding: '6px 8px',
    background: 'var(--dsw-alias-bg-layer-1, #17181c)',
    color: 'var(--dsw-alias-label-primary, inherit)',
  },
  rowItem: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    padding: '4px 6px',
    borderBottom: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.22))',
    fontSize: 11,
    color: 'var(--dsw-alias-label-primary, inherit)',
  },
}

const REEL_UI_PREFS_KEY = 'wunderkammer.reel.ui.v1'

type ExportProfileId = '480p-draft' | '720p-standard' | '1080p-standard' | '1080p-cinema'

const EXPORT_PROFILES: ReadonlyArray<{
  id: ExportProfileId
  label: string
  preset: ReelExportPreset
  quality: ReelExportQuality
}> = [
  { id: '480p-draft', label: '480p Draft', preset: '480p', quality: 'draft' },
  { id: '720p-standard', label: '720p Std', preset: '720p', quality: 'standard' },
  { id: '1080p-standard', label: '1080p Std', preset: '1080p', quality: 'standard' },
  { id: '1080p-cinema', label: '1080p Cinema', preset: '1080p', quality: 'cinema' },
]

interface ReelUiPrefs {
  cameraMode?: CameraMode
  drawerOpen?: boolean
  speedIdx?: number
  exportDevice?: 'cpu' | 'gpu'
  exportProfile?: ExportProfileId
  safeFrame?: boolean
}

function loadReelUiPrefs(): ReelUiPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(REEL_UI_PREFS_KEY)
    if (!raw) return {}
    const p = JSON.parse(raw) as ReelUiPrefs
    return p && typeof p === 'object' ? p : {}
  } catch {
    return {}
  }
}

function saveReelUiPrefs(prefs: ReelUiPrefs): void {
  try {
    globalThis.localStorage?.setItem(REEL_UI_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    /* ignore storage quota / private mode errors */
  }
}

export function ReelPane(): React.JSX.Element {
  const stageContainerRef = React.useRef<HTMLDivElement | null>(null)
  const stageRef = React.useRef<ReelStage | null>(null)
  const loadedStampRef = React.useRef<string>('')
  const loadedReelKeyRef = React.useRef<string>('')
  const loadedStepKeyRef = React.useRef<string>('')
  const fetchSeqRef = React.useRef<number>(0)
  const initialPrefsRef = React.useRef<ReelUiPrefs | null>(null)
  if (initialPrefsRef.current === null) initialPrefsRef.current = loadReelUiPrefs()

  const [state, setState] = React.useState<ReelStatePayload | null>(null)
  const [playing, setPlaying] = React.useState(true)
  const [loop, setLoop] = React.useState(true)
  const [speedIdx, setSpeedIdx] = React.useState(() => {
    const idx = initialPrefsRef.current?.speedIdx
    return typeof idx === 'number' && idx >= 0 && idx < SPEEDS.length ? idx : 1
  })
  const [tickModeIdx, setTickModeIdx] = React.useState(0)
  const [tickOverride, setTickOverride] = React.useState<number | null | undefined>(undefined)
  const [cameraMode, setCameraMode] = React.useState<CameraMode>(
    initialPrefsRef.current.cameraMode === 'director' ? 'director' : 'free',
  )
  const [timeS, setTimeS] = React.useState(0)
  const [activeShotId, setActiveShotId] = React.useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = React.useState(Boolean(initialPrefsRef.current.drawerOpen))
  const [safeFrameOn, setSafeFrameOn] = React.useState<boolean>(Boolean(initialPrefsRef.current.safeFrame))
  const [safeFrameUserTouched, setSafeFrameUserTouched] = React.useState<boolean>(
    initialPrefsRef.current.safeFrame !== undefined,
  )
  const [stageSize, setStageSize] = React.useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [checkReport, setCheckReport] = React.useState<ReelCheckReport | null>(null)
  const [exportJob, setExportJob] = React.useState<ReelExportJob | null>(null)
  const [exportDevice, setExportDevice] = React.useState<'cpu' | 'gpu'>(
    initialPrefsRef.current.exportDevice === 'gpu' ? 'gpu' : 'cpu',
  )
  const [exportProfile, setExportProfile] = React.useState<ExportProfileId>(() => {
    const saved = initialPrefsRef.current?.exportProfile
    return EXPORT_PROFILES.some((p) => p.id === saved) ? saved! : '480p-draft'
  })
  const [liveRecPct, setLiveRecPct] = React.useState<number | null>(null)
  const [savedExports, setSavedExports] = React.useState<
    Array<{ filename: string; bytes: number; updatedAt: string; downloadUrl: string; jsonDownloadUrl?: string; srtDownloadUrl?: string }>
  >([])
  const bgUploadInputRef = React.useRef<HTMLInputElement | null>(null)
  const [statusMsg, setStatusMsg] = React.useState<string>('')

  React.useEffect(() => {
    saveReelUiPrefs({
      cameraMode,
      drawerOpen,
      speedIdx,
      exportDevice,
      exportProfile,
      ...(safeFrameUserTouched ? { safeFrame: safeFrameOn } : {}),
    })
  }, [cameraMode, drawerOpen, speedIdx, exportDevice, exportProfile, safeFrameOn, safeFrameUserTouched])

  // Track stage container size for pixel-accurate 9:16 center-third safe-frame overlay
  React.useEffect(() => {
    const el = stageContainerRef.current
    if (!el) return
    const update = () => setStageSize({ w: el.clientWidth, h: el.clientHeight })
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Mount Three.js ReelStage once
  React.useEffect(() => {
    const el = stageContainerRef.current
    if (!el) return
    const stage = new ReelStage(el, {
      onTimeUpdate: (t, shot) => {
        setTimeS(t)
        setActiveShotId(shot)
      },
      onCameraModeChange: (m) => setCameraMode(m),
      onPlayingChange: (p) => setPlaying(p),
    })
    stage.setCameraMode(cameraMode)
    stage.setSpeed(SPEEDS[speedIdx] ?? 1)
    stageRef.current = stage
    return () => {
      stage.dispose()
      stageRef.current = null
    }
  }, [])

  const fetchState = React.useCallback(async () => {
    const seq = ++fetchSeqRef.current
    try {
      const res = await fetch('/api/reel/state?client=live', { cache: 'no-store' })
      if (!res.ok || seq !== fetchSeqRef.current) return
      const payload = (await res.json()) as ReelStatePayload
      if (!payload.ok || seq !== fetchSeqRef.current) return
      setState(payload)

      const stage = stageRef.current
      if (!stage) return

      // Reload GLB only when scene or buildStamp changed
      const stampKey = `${payload.scene}:${payload.buildStamp ?? 'none'}`
      if (payload.hasGlb && stampKey !== loadedStampRef.current) {
        const glbRes = await fetch(
          `/api/reel/glb?scene=${encodeURIComponent(payload.scene)}&v=${encodeURIComponent(payload.buildStamp ?? '')}`,
          { cache: 'no-store' },
        )
        if (glbRes.ok && seq === fetchSeqRef.current) {
          const buf = await glbRes.arrayBuffer()
          if (seq !== fetchSeqRef.current) return
          await stage.loadGlb(buf)
          loadedStampRef.current = stampKey
        }
      }

      if (seq !== fetchSeqRef.current) return

      // Recompile AnimationClip only when reel changed
      const r = payload.reel
      const effBg = payload.effectiveBackground ?? resolveBackgroundSpec(r.background, payload.sceneBackground)
      const bgImgUrl =
        effBg.mode === 'hdri' && effBg.hdriPath
          ? `/api/reel/background/image?scene=${encodeURIComponent(payload.scene)}&reel=${encodeURIComponent(r.name)}&v=${encodeURIComponent(effBg.hdriPath)}`
          : undefined
      const bgKey = JSON.stringify(effBg)
      stage.setBackground(effBg, { imageUrl: bgImgUrl })
      const clipsKey = payload.actionClips ? Object.keys(payload.actionClips).sort().join(',') : ''
      const reelKey = `${payload.scene}:${r.name}:${r.updatedAt}:${r.durationS}:${r.loop}:${r.cues.length}:${r.shots.length}:${r.textCards?.length ?? 0}:${r.safeFrame ?? ''}:${r.stepFps ?? ''}:${r.bpm ?? ''}:${r.jitterMm ?? ''}:${r.jitterDeg ?? ''}:${bgKey}:${clipsKey}`
      if (reelKey !== loadedReelKeyRef.current) {
        stage.setReel(r, payload.sceneBackground, { backgroundImageUrl: bgImgUrl, actionClips: payload.actionClips })
        setLoop(r.loop)
        const stepKey = `${r.name}:${r.stepFps ?? ''}`
        if (stepKey !== loadedStepKeyRef.current) {
          loadedStepKeyRef.current = stepKey
          setTickOverride(undefined)
          const specFps = typeof r.stepFps === 'number' && r.stepFps > 0 ? r.stepFps : null
          const hit = TICK_MODES.findIndex((m) => m.fps === specFps)
          setTickModeIdx(hit >= 0 ? hit : 0)
        }
        loadedReelKeyRef.current = reelKey
      }
    } catch {
      /* ignore transient poll error */
    }
  }, [])

  React.useEffect(() => {
    const sc = state?.scene
    if (!sc) return
    let cancelled = false
    void fetch(`/api/reel/exports?scene=${encodeURIComponent(sc)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; exports?: Array<{ filename: string; bytes: number; updatedAt: string; downloadUrl: string }> } | null) => {
        if (!cancelled && d?.ok && Array.isArray(d.exports)) {
          setSavedExports(d.exports)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [state?.scene, exportJob?.status])

  React.useEffect(() => {
    void fetchState()
    const timer = window.setInterval(() => void fetchState(), 2000)
    const snapTimer = window.setInterval(async () => {
      const stage = stageRef.current
      if (!stage || !loadedStampRef.current) return
      try {
        const res = await fetch('/api/reel/snapshot/pending', { cache: 'no-store' })
        if (!res.ok) return
        const data = (await res.json()) as {
          pending?: { id: string; scene: string; reel?: string; updatedAt?: string; rev?: number; plan: any } | null
        }
        if (!data.pending || !loadedStampRef.current.startsWith(`${data.pending.scene}:`)) return
        // renderSnapshotPlan applies plan.frames[i] transforms directly, so we only need the matching scene GLB loaded;
        // if the reel updatedAt is newer than our last poll, kick a background fetchState() so the live viewport catches up too.
        if (
          data.pending.reel &&
          data.pending.updatedAt &&
          loadedReelKeyRef.current !== `${data.pending.scene}:${data.pending.reel}:${data.pending.updatedAt}`
        ) {
          void fetchState()
        }
        const images = stage.renderSnapshotPlan(data.pending.plan)
        if (images.length > 0) {
          await fetch('/api/reel/snapshot/submit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: data.pending.id, images }),
          })
        }
      } catch {
        /* non-fatal */
      }
    }, 600)
    const onFocus = () => void fetchState()
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(timer)
      window.clearInterval(snapTimer)
      window.removeEventListener('focus', onFocus)
    }
  }, [fetchState])

  const persistSpec = async (next: ReelSpec) => {
    if (!state) return
    const res = await fetch('/api/reel/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scene: state.scene, spec: next }),
    })
    if (res.ok) {
      loadedReelKeyRef.current = ''
      await fetchState()
    }
  }

  const switchReel = async (reelName: string) => {
    if (!state) return
    await fetch('/api/reel/active', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scene: state.scene, reel: reelName }),
    })
    loadedReelKeyRef.current = ''
    await fetchState()
  }

  const createNewReel = async () => {
    if (!state) return
    const raw = window.prompt('New reel name (e.g. idle, trailer, turntable):', 'trailer')
    if (!raw || !raw.trim()) return
    const name = raw.trim().replace(/[^A-Za-z0-9._-]/g, '_')
    await persistSpec({
      version: 1,
      name,
      durationS: 12,
      loop: name === 'idle',
      cues: [],
      shots: [],
      updatedAt: new Date().toISOString(),
    })
  }

  const runCheck = async () => {
    if (!state) return
    setStatusMsg('Checking…')
    try {
      const res = await fetch(
        `/api/reel/check?scene=${encodeURIComponent(state.scene)}&reel=${encodeURIComponent(state.activeReel)}`,
        { cache: 'no-store' },
      )
      if (res.ok) {
        const rep = (await res.json()) as ReelCheckReport
        setCheckReport(rep)
        setDrawerOpen(true)
        setStatusMsg(`${rep.elapsedMs}ms · ${rep.errorCount} err, ${rep.warnCount} warn`)
      }
    } catch {
      setStatusMsg('Check failed')
    }
  }

  const startDirectorExport = async () => {
    if (!state) return
    const prof = EXPORT_PROFILES.find((p) => p.id === exportProfile) ?? EXPORT_PROFILES[0]!
    const devLabel = exportDevice === 'gpu' ? 'GPU' : 'CPU'
    setStatusMsg(`Starting ${devLabel} MP4 export (${prof.label})…`)
    try {
      const res = await fetch('/api/reel/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          scene: state.scene,
          reel: state.activeReel,
          preset: prof.preset,
          quality: prof.quality,
          renderDevice: exportDevice,
          camera: 'director',
        }),
      })
      const data = (await res.json()) as { ok: boolean; job?: ReelExportJob; error?: string }
      if (data.job) setExportJob(data.job)
      if (!data.ok) {
        setStatusMsg(data.error ?? 'Export failed to start')
      } else {
        setStatusMsg(`Exporting ${data.job?.totalFrames ?? 0} frames (${prof.label} · ${devLabel})…`)
      }
    } catch {
      setStatusMsg('Export request failed')
    }
  }

  const toggleLiveWebglRecord = async () => {
    const stage = stageRef.current
    if (!stage || !state) return
    if (liveRecPct !== null) {
      stage.cancelRecording()
      setLiveRecPct(null)
      setStatusMsg('Live recording cancelled')
      return
    }
    setLiveRecPct(0)
    setStatusMsg(`Recording live 1× WebGL (${state.reel.durationS}s)…`)
    try {
      const blob = await stage.recordReelWebm({
        onProgress: (pct) => setLiveRecPct(pct),
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${state.scene}-${state.activeReel}-live.webm`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
      setStatusMsg(`Live WebM saved (${(blob.size / (1024 * 1024)).toFixed(1)} MB)`)
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Live recording failed')
    } finally {
      setLiveRecPct(null)
    }
  }

  const handleUpload360Bg = async (file: File) => {
    if (!state) return
    setStatusMsg(`Uploading 360° skydome (${file.name})…`)
    try {
      const buf = await file.arrayBuffer()
      const bytes = new Uint8Array(buf)
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      }
      const dataBase64 = btoa(bin)
      const res = await fetch('/api/reel/background/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          scene: state.scene,
          reel: state.activeReel,
          scope: 'scene',
          filename: file.name,
          dataBase64,
        }),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (!data.ok) {
        setStatusMsg(data.error ?? '360° upload failed')
      } else {
        loadedReelKeyRef.current = ''
        setStatusMsg(`360° Skydome active: ${file.name}`)
        void fetchState()
      }
    } catch {
      setStatusMsg('360° upload failed')
    }
  }

  const cancelDirectorExport = async () => {
    if (!exportJob) return
    try {
      const res = await fetch('/api/reel/export/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: exportJob.id }),
      })
      const data = (await res.json()) as { ok: boolean; job?: ReelExportJob }
      if (data.job) setExportJob(data.job)
      setStatusMsg('Export cancelled')
    } catch {
      /* ignore */
    }
  }

  // Hydrate any already-running or agent-started export job on mount and while idle
  React.useEffect(() => {
    const isActive =
      exportJob?.status === 'queued' || exportJob?.status === 'rendering' || exportJob?.status === 'encoding'
    if (isActive) return
    let cancelled = false
    const checkActiveExport = async () => {
      try {
        const res = await fetch('/api/reel/export/status', { cache: 'no-store' })
        if (!res.ok || cancelled) return
        const data = (await res.json()) as { ok: boolean; job: ReelExportJob | null }
        const j = data.job
        if (!j || cancelled) return
        if (j.status === 'queued' || j.status === 'rendering' || j.status === 'encoding') {
          setExportJob(j)
          if (j.status === 'rendering') {
            setStatusMsg(`Rendering ${j.framesRendered}/${j.totalFrames} (${j.progressPct}%)…`)
          } else if (j.status === 'encoding') {
            setStatusMsg(`Encoding MP4 (${j.progressPct}%)…`)
          }
        }
      } catch {
        /* ignore transient poll error */
      }
    }
    void checkActiveExport()
    const timer = window.setInterval(() => void checkActiveExport(), 5000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [exportJob?.status])

  React.useEffect(() => {
    if (!exportJob) return
    if (exportJob.status !== 'queued' && exportJob.status !== 'rendering' && exportJob.status !== 'encoding') return
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/reel/export/status?id=${encodeURIComponent(exportJob.id)}`, { cache: 'no-store' })
        if (!res.ok) return
        const data = (await res.json()) as { ok: boolean; job: ReelExportJob | null }
        if (!data.job) return
        setExportJob(data.job)
        if (data.job.status === 'rendering') {
          setStatusMsg(`Rendering ${data.job.framesRendered}/${data.job.totalFrames} (${data.job.progressPct}%)…`)
        } else if (data.job.status === 'encoding') {
          setStatusMsg(`Encoding MP4 (${data.job.progressPct}%)…`)
        } else if (data.job.status === 'done') {
          setStatusMsg(`Export ready: ${data.job.filename ?? 'director-cut.mp4'}`)
        } else if (data.job.status === 'error') {
          setStatusMsg(`Export error: ${data.job.error ?? 'failed'}`)
        }
      } catch {
        /* ignore transient poll error */
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [exportJob?.id, exportJob?.status])

  const openPopout = () => {
    const q = new URLSearchParams({ follow: '1', mode: 'reel' })
    if (state?.scene) q.set('scene', state.scene)
    if (state?.activeReel) q.set('reel', state.activeReel)
    window.open(`/api/reel/player?${q.toString()}`, 'wunderkammer-reel-player', 'width=1200,height=760')
  }

  const reel = state?.reel
  const durationS = reel?.durationS ?? 12
  const effectiveSafeFrame = safeFrameUserTouched ? safeFrameOn : reel?.safeFrame === '9:16'
  const activeTextCards = React.useMemo(
    () => (reel ? getActiveTextCardsAt(reel, timeS) : []),
    [reel, timeS],
  )
  const safeRect = React.useMemo(
    () => (effectiveSafeFrame && stageSize.w > 20 && stageSize.h > 20 ? computeSafeFrameGuide(stageSize.w, stageSize.h) : null),
    [effectiveSafeFrame, stageSize.w, stageSize.h],
  )
  const effectiveStepFps =
    tickOverride !== undefined
      ? tickOverride
      : typeof reel?.stepFps === 'number' && reel.stepFps > 0
        ? reel.stepFps
        : null
  const reelNames = React.useMemo(() => {
    const set = new Set<string>(['idle'])
    for (const r of state?.reels ?? []) set.add(r.name)
    if (state?.activeReel) set.add(state.activeReel)
    return [...set]
  }, [state])

  return (
    <div style={s.root}>
      {/* Header */}
      <div style={s.header}>
        <span style={s.badge} title={state?.scene ?? 'current'}>
          {state?.scene ?? 'current'}
        </span>
        <select
          style={s.select}
          value={state?.activeReel ?? 'idle'}
          onChange={(e) => void switchReel(e.target.value)}
          title="Active reel"
        >
          {reelNames.map((rn) => (
            <option key={rn} value={rn}>
              {rn}
            </option>
          ))}
        </select>
        <button type="button" style={s.btn} onClick={() => void createNewReel()} title="Create named reel">
          +
        </button>

        <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
          <button
            type="button"
            style={cameraMode === 'free' ? s.btnActive : s.btn}
            onClick={() => stageRef.current?.setCameraMode('free')}
            title="Orbit / WASD freely while diorama plays"
          >
            Free Orbit
          </button>
          <button
            type="button"
            style={cameraMode === 'director' ? s.btnActive : s.btn}
            onClick={() => stageRef.current?.setCameraMode('director')}
            title="Follow scripted reel_camera shots"
          >
            Director Cut
          </button>
          <button type="button" style={s.btn} onClick={openPopout} title="Open standalone side cinema player">
            ↗ Pop out
          </button>
        </div>
      </div>

      {/* Live 3D Stage */}
      <div style={s.stageWrap}>
        <div ref={stageContainerRef} style={{ width: '100%', height: '100%' }} />
        {safeRect && (
          <svg
            width={safeRect.viewportWidth}
            height={safeRect.viewportHeight}
            viewBox={`0 0 ${safeRect.viewportWidth} ${safeRect.viewportHeight}`}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
            aria-hidden
          >
            {safeRect.cropX > 0 && (
              <>
                <rect x={0} y={0} width={safeRect.cropX} height={safeRect.viewportHeight} fill="rgba(10,12,16,0.24)" />
                <rect
                  x={safeRect.cropX + safeRect.cropW}
                  y={0}
                  width={Math.max(0, safeRect.viewportWidth - (safeRect.cropX + safeRect.cropW))}
                  height={safeRect.viewportHeight}
                  fill="rgba(10,12,16,0.24)"
                />
              </>
            )}
            <line
              x1={safeRect.cropX}
              y1={safeRect.cropY}
              x2={safeRect.cropX}
              y2={safeRect.cropY + safeRect.cropH}
              stroke="rgba(212,161,76,0.92)"
              strokeWidth={1.5}
              strokeDasharray="6 4"
            />
            <line
              x1={safeRect.cropX + safeRect.cropW}
              y1={safeRect.cropY}
              x2={safeRect.cropX + safeRect.cropW}
              y2={safeRect.cropY + safeRect.cropH}
              stroke="rgba(212,161,76,0.92)"
              strokeWidth={1.5}
              strokeDasharray="6 4"
            />
            <line
              x1={safeRect.cropX + 4}
              y1={safeRect.topSafeY}
              x2={safeRect.cropX + safeRect.cropW - 4}
              y2={safeRect.topSafeY}
              stroke="rgba(212,161,76,0.45)"
              strokeWidth={1}
              strokeDasharray="3 4"
            />
            <line
              x1={safeRect.cropX + 4}
              y1={safeRect.bottomSafeY}
              x2={safeRect.cropX + safeRect.cropW - 4}
              y2={safeRect.bottomSafeY}
              stroke="rgba(212,161,76,0.45)"
              strokeWidth={1}
              strokeDasharray="3 4"
            />
            <rect
              x={safeRect.cropX + (safeRect.cropW - 34) * 0.5}
              y={safeRect.cropY + 6}
              width={34}
              height={16}
              rx={3}
              fill="rgba(20,23,28,0.8)"
            />
            <text
              x={safeRect.cropX + safeRect.cropW * 0.5}
              y={safeRect.cropY + 17}
              textAnchor="middle"
              fill="#d4a14c"
              fontSize={10}
              fontFamily="ui-monospace, monospace"
              fontWeight={700}
            >
              9:16
            </text>
          </svg>
        )}
        <div style={s.hudPill}>
          {cameraMode === 'director' ? `🎬 ${activeShotId ?? 'Director Cut'}` : '🌐 Free Orbit'}
          {effectiveStepFps ? ` · 🎞 ${effectiveStepFps} fps` : ''}
          {reel?.bpm ? ` · ♩ ${reel.bpm} bpm` : ''}
          {reel ? ` · ${reel.cues.length} cues · ${reel.shots.length} shots` : ''}
        </div>
        {activeTextCards.length > 0 && (
          <div
            style={{
              position: 'absolute',
              left: '50%',
              bottom: 12,
              transform: 'translateX(-50%)',
              maxWidth: '88%',
              padding: '5px 10px',
              borderRadius: 6,
              background: 'rgba(14, 17, 22, 0.84)',
              border: '1px solid rgba(212, 161, 76, 0.45)',
              color: '#f5efe2',
              fontSize: 12,
              fontWeight: 600,
              textAlign: 'center',
              whiteSpace: 'pre-line',
              pointerEvents: 'none',
            }}
          >
            {activeTextCards.map((c) => c.text).join('\n')}
          </div>
        )}
        {!state?.hasGlb && (
          <div style={s.emptyOverlay}>
            <div style={{ fontWeight: 600, color: '#e8e2d5' }}>The Reel — Cinema Stage</div>
            <div>Build a scene in The Sprue first, then direct it with reel_direct / reel_camera.</div>
          </div>
        )}
      </div>

      {/* Transport Bar */}
      <div style={s.transport}>
        <div style={s.transportRow}>
          <button
            type="button"
            style={s.btnActive}
            onClick={() => stageRef.current?.setPlaying(!playing)}
            title="Play / Pause (Space)"
          >
            {playing ? '⏸' : '▶'}
          </button>
          <input
            type="range"
            min={0}
            max={durationS}
            step={0.05}
            value={Math.min(durationS, timeS)}
            onChange={(e) => stageRef.current?.seek(Number(e.target.value))}
            style={s.scrubber}
          />
          <span style={s.timecode}>
            {timeS.toFixed(1)}s / {durationS.toFixed(1)}s
          </span>
        </div>

        <div style={s.transportRow}>
          <button
            type="button"
            style={loop ? s.btnActive : s.btn}
            onClick={() => {
              const next = !loop
              setLoop(next)
              stageRef.current?.setLoop(next)
            }}
          >
            Loop
          </button>
          <button
            type="button"
            style={s.btn}
            onClick={() => {
              const nextIdx = (speedIdx + 1) % SPEEDS.length
              setSpeedIdx(nextIdx)
              stageRef.current?.setSpeed(SPEEDS[nextIdx]!)
            }}
          >
            {SPEEDS[speedIdx]}×
          </button>
          <button
            type="button"
            style={effectiveStepFps ? s.btnActive : s.btn}
            onClick={() => {
              const nextIdx = (tickModeIdx + 1) % TICK_MODES.length
              const nextFps = TICK_MODES[nextIdx]!.fps
              setTickModeIdx(nextIdx)
              setTickOverride(nextFps)
              stageRef.current?.setStepFps(nextFps)
            }}
            title="Toggle Stop-Motion master tick (Smooth 60 FPS / 12 fps on twos / 8 fps / 6 fps)"
          >
            🎞 {effectiveStepFps ? `${effectiveStepFps} fps` : 'Smooth'}
          </button>
          {(() => {
            const effBg: ReelBackgroundSpec =
              state?.effectiveBackground ?? resolveBackgroundSpec(reel?.background, state?.sceneBackground)
            const curPreset = effBg.preset ?? (effBg.mode === 'grid' ? 'workshop_grid' : 'custom')
            const applyBg = async (nextBg: ReelBackgroundSpec) => {
              stageRef.current?.setBackground(nextBg)
              if (!state) return
              setState((prev) => (prev ? { ...prev, sceneBackground: nextBg, effectiveBackground: nextBg } : prev))
              try {
                await fetch('/api/reel/background', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ scene: state.scene, reel: state.activeReel, background: nextBg, scope: 'scene' }),
                })
                loadedReelKeyRef.current = ''
                void fetchState()
              } catch {
                /* ignore transient save error */
              }
            }
            return (
              <>
                <select
                  style={s.select}
                  value={curPreset}
                  title="World Skydome backdrop (applies to all reels in this scene; rendered in Three.js & Blender World)"
                  onChange={(e) => {
                    const id = e.target.value as ReelBackgroundPreset
                    const base = REEL_BACKGROUND_PRESETS[id]
                    if (!base) return
                    void applyBg({ ...base })
                  }}
                >
                  {curPreset === 'custom' && <option value="custom">Sky: Custom</option>}
                  {REEL_BACKGROUND_PRESET_LIST.map((p) => (
                    <option key={p.id} value={p.id}>
                      ☀ {p.shortLabel}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  style={effBg.showGrid ? s.btnActive : s.btn}
                  title="Toggle floor matrix grid"
                  onClick={() => void applyBg({ ...effBg, showGrid: !effBg.showGrid })}
                >
                  ▦
                </button>
                <input
                  ref={bgUploadInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,.hdr"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void handleUpload360Bg(f)
                  }}
                />
                <button
                  type="button"
                  style={effBg.mode === 'hdri' ? s.btnActive : s.btn}
                  title="Upload any 360° equirectangular panorama (.png/.jpg/.webp/.hdr) as infinite World Skydome"
                  onClick={() => bgUploadInputRef.current?.click()}
                >
                  🖼 360°
                </button>
              </>
            )
          })()}
          <button
            type="button"
            style={effectiveSafeFrame ? s.btnActive : s.btn}
            onClick={() => {
              const next = !effectiveSafeFrame
              setSafeFrameUserTouched(true)
              setSafeFrameOn(next)
            }}
            title="Toggle 9:16 center-third Dual-Delivery safe-frame guides (16:9 feature + 9:16 vertical Short crop)"
          >
            📱 9:16
          </button>
          <button type="button" style={s.btn} onClick={() => stageRef.current?.resetView()}>
            Reset
          </button>
          <button type="button" style={s.btn} onClick={() => void runCheck()}>
            Check
          </button>
          <button
            type="button"
            style={liveRecPct !== null ? s.btnActive : s.btn}
            onClick={() => void toggleLiveWebglRecord()}
            title="Instant 1× real-time GPU WebGL recording (.webm) directly from this viewport"
          >
            {liveRecPct !== null ? `⏺ ${liveRecPct}% ✕` : '⚡ Rec'}
          </button>
          <button
            type="button"
            style={exportDevice === 'gpu' ? s.btnActive : s.btn}
            onClick={() => {
              const next: 'cpu' | 'gpu' = exportDevice === 'gpu' ? 'cpu' : 'gpu'
              setExportDevice(next)
              if (next === 'gpu' && exportProfile === '480p-draft') {
                setExportProfile('1080p-standard')
              } else if (next === 'cpu' && (exportProfile === '1080p-cinema' || exportProfile === '1080p-standard')) {
                setExportProfile('480p-draft')
              }
            }}
            title={
              exportDevice === 'gpu'
                ? 'GPU hardware render ON (20–50× faster; disable if a local LLM needs VRAM)'
                : 'CPU GPU-safe mode ON (click to enable fast hardware GPU rendering when VRAM is free)'
            }
          >
            {exportDevice === 'gpu' ? '⚡ GPU' : 'CPU'}
          </button>
          <select
            style={s.select}
            value={exportProfile}
            onChange={(e) => setExportProfile(e.target.value as ExportProfileId)}
            title="MP4 export resolution & Blender EEVEE quality"
          >
            {EXPORT_PROFILES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          {exportJob && (exportJob.status === 'queued' || exportJob.status === 'rendering' || exportJob.status === 'encoding') ? (
            <button
              type="button"
              style={s.btnActive}
              onClick={() => void cancelDirectorExport()}
              title={`Click to cancel (${exportJob.framesRendered}/${exportJob.totalFrames}f · ${(exportJob.renderDevice ?? 'cpu').toUpperCase()}${exportJob.renderer ? ` · ${exportJob.renderer}` : ''}${exportJob.renderFps ? ` · ${exportJob.renderFps} fps` : ''}${exportJob.etaMs ? ` · ETA ${Math.ceil(exportJob.etaMs / 1000)}s` : ''})`}
            >
              ⏳ {exportJob.progressPct}%{exportJob.etaMs ? ` · ${Math.ceil(exportJob.etaMs / 1000)}s` : ''} ✕
            </button>
          ) : (
            <button
              type="button"
              style={s.btn}
              onClick={() => void startDirectorExport()}
              title={`Export Director Cut MP4 (${EXPORT_PROFILES.find((p) => p.id === exportProfile)?.label ?? '480p Draft'} · ${exportDevice.toUpperCase()})`}
            >
              🎬 MP4
            </button>
          )}
          {exportJob?.status === 'done' && exportJob.downloadUrl && (
            <>
              <a
                href={exportJob.downloadUrl}
                download={exportJob.filename ?? 'director-cut.mp4'}
                style={{ ...s.btnActive, textDecoration: 'none' }}
                title={`Download ${exportJob.filename ?? 'MP4'}`}
              >
                ⬇ MP4
              </a>
              {exportJob.sidecars?.srtDownloadUrl && (
                <a
                  href={exportJob.sidecars.srtDownloadUrl}
                  download={exportJob.sidecars.srtFilename ?? 'text-cards.srt'}
                  style={{ ...s.btn, textDecoration: 'none' }}
                  title={`Download ${exportJob.sidecars.srtFilename ?? 'SRT'} (${exportJob.sidecars.cardCount} cards)`}
                >
                  ⬇ .srt
                </a>
              )}
              {exportJob.sidecars?.jsonDownloadUrl && (
                <a
                  href={exportJob.sidecars.jsonDownloadUrl}
                  download={exportJob.sidecars.jsonFilename ?? 'text-cards.json'}
                  style={{ ...s.btn, textDecoration: 'none' }}
                  title={`Download ${exportJob.sidecars.jsonFilename ?? 'JSON'} timing sidecar for Flimmerkiste`}
                >
                  ⬇ .json
                </a>
              )}
            </>
          )}
          {savedExports.length > 0 && (
            <select
              style={s.select}
              value=""
              title="Download any saved MP4 export for this scene from ~/.dsh-wunderkammer/sprue/<scene>/reels/exports/"
              onChange={(e) => {
                const url = e.target.value
                if (!url) return
                const hit = savedExports.find((x) => x.downloadUrl === url)
                const a = document.createElement('a')
                a.href = url
                a.download = hit?.filename ?? 'export.mp4'
                document.body.appendChild(a)
                a.click()
                a.remove()
                setStatusMsg(`Downloading ${hit?.filename ?? 'export.mp4'}`)
              }}
            >
              <option value="">🎞 Exports ({savedExports.length})</option>
              {savedExports.map((ex) => (
                <option key={ex.filename} value={ex.downloadUrl}>
                  ⬇ {ex.filename} ({(ex.bytes / (1024 * 1024)).toFixed(1)} MB)
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            style={s.btn}
            title="Insert current timecode & shot reference directly into chat composer"
            onClick={() => {
              const sc = state?.scene ?? 'current'
              const rl = state?.activeReel ?? 'idle'
              const sh = activeShotId ? ` @shot:${activeShotId}` : ''
              const ref = `@scene:${sc} @reel:${rl} @t:${timeS.toFixed(1)}s${sh} `
              insertReelNoteIntoComposer(ref)
              setStatusMsg(`Pinned ${ref.trim()}`)
            }}
          >
            📌 Pin @t
          </button>
          <button
            type="button"
            style={s.btn}
            title="Grab current Free-Orbit camera pose as an exact tripod shot (move:static eye/target/lensMm) into chat"
            onClick={() => {
              const h = stageRef.current?.getCameraHint()
              if (!h) return
              const ref = `@camera(move:"static" eye:[${h.eyeMm.join(',')}] target:[${h.targetMm.join(',')}] lensMm:${h.lensMm} az:${h.azimuthDeg}deg el:${h.elevationDeg}deg) `
              insertReelNoteIntoComposer(ref)
              setStatusMsg(`Grabbed tripod eye=[${h.eyeMm.join(',')}] target=[${h.targetMm.join(',')}]`)
            }}
          >
            📷 Angle
          </button>
          <button
            type="button"
            onClick={() => setDrawerOpen((v) => !v)}
            style={{ ...(drawerOpen ? s.btnActive : s.btn), marginLeft: 'auto' }}
          >
            Cues ({(reel?.cues.length ?? 0) + (reel?.shots.length ?? 0)})
          </button>
        </div>

        {reel && reel.shots.length > 0 && (
          <div style={s.shotStrip}>
            {reel.shots.map((sh) => {
              const [t0, t1] = resolveShotWindow(sh, reel)
              const beatSuffix = Array.isArray(sh.beats) && sh.beats.length >= 2 ? `, beats ${sh.beats[0]}–${sh.beats[1]}` : ''
              return (
                <button
                  key={sh.id}
                  type="button"
                  style={activeShotId === sh.id ? s.btnActive : s.btn}
                  onClick={() => {
                    stageRef.current?.seek(t0)
                    stageRef.current?.setCameraMode('director')
                  }}
                  title={`${sh.move} on ${Array.isArray(sh.subject) ? 'point' : sh.subject} (${round1(t0)}–${round1(t1)}s${beatSuffix})`}
                >
                  {sh.id}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Collapsible Cues, Shots & Lint Drawer */}
      {drawerOpen && reel && (
        <div style={s.drawer}>
          {statusMsg && (
            <div style={{ fontSize: 11, color: '#d4a14c', marginBottom: 4 }}>{statusMsg}</div>
          )}
          {checkReport && checkReport.findings.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              {checkReport.findings.map((f, idx) => (
                <div
                  key={`${f.id}-${idx}`}
                  style={{
                    fontSize: 11,
                    padding: '3px 6px',
                    marginBottom: 3,
                    borderRadius: 4,
                    background: f.severity === 'error' ? 'rgba(239,68,68,0.18)' : 'rgba(234,179,8,0.16)',
                  }}
                >
                  <strong>[{f.kind}]</strong> {f.message} — <em>{f.fix}</em>
                </div>
              ))}
            </div>
          )}

          {reel.cues.length === 0 && reel.shots.length === 0 && (
            <div style={{ opacity: 0.65 }}>No cues or shots in "{reel.name}" yet.</div>
          )}

          {reel.cues.map((c) => (
            <div key={c.id} style={{ ...s.rowItem, opacity: c.muted ? 0.45 : 1 }}>
              <span>
                <strong>{c.id}</strong> · {c.verb} →{' '}
                <code>
                  {c.verb === 'hand_lock'
                    ? `${typeof c.from === 'string' ? c.from : (c.target ?? '')} ↔ ${Array.isArray(c.to) ? `[${c.to.join(',')}]` : (c.to ?? '')}`
                    : (c.target ?? c.actor ?? '')}
                </code>
              </span>
              <span style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  style={s.btn}
                  onClick={() =>
                    void persistSpec({
                      ...reel,
                      cues: reel.cues.map((x) => (x.id === c.id ? { ...x, muted: !x.muted } : x)),
                    })
                  }
                >
                  {c.muted ? 'Unmute' : 'Mute'}
                </button>
                <button
                  type="button"
                  style={s.btn}
                  onClick={() =>
                    void persistSpec({
                      ...reel,
                      cues: reel.cues.filter((x) => x.id !== c.id),
                    })
                  }
                >
                  ✕
                </button>
              </span>
            </div>
          ))}

          {reel.shots.map((sh) => {
            const [t0, t1] = resolveShotWindow(sh, reel)
            const beatSuffix = Array.isArray(sh.beats) && sh.beats.length >= 2 ? ` · b${sh.beats[0]}–${sh.beats[1]}` : ''
            return (
              <div key={sh.id} style={{ ...s.rowItem, opacity: sh.muted ? 0.45 : 1 }}>
                <span>
                  🎬 <strong>{sh.id}</strong> · {sh.move} [{round1(t0)}–{round1(t1)}s{beatSuffix}]
                </span>
                <span style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    style={s.btn}
                    onClick={() =>
                      void persistSpec({
                        ...reel,
                        shots: reel.shots.map((x) => (x.id === sh.id ? { ...x, muted: !x.muted } : x)),
                      })
                    }
                  >
                    {sh.muted ? 'Unmute' : 'Mute'}
                  </button>
                  <button
                    type="button"
                    style={s.btn}
                    onClick={() =>
                      void persistSpec({
                        ...reel,
                        shots: reel.shots.filter((x) => x.id !== sh.id),
                      })
                    }
                  >
                    ✕
                  </button>
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
