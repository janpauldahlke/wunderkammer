/**
 * Standalone zero-chrome cinema player served at `/api/reel/player`.
 * Bundled as IIFE (`lib/player.js`) with zero React/DSH externals so it can be
 * popped out beside DSH or locked on a second monitor.
 */
import type { CameraMode, ReelStatePayload } from '../shared/types.ts'
import { ReelStage } from './stage.ts'

function mountStandalonePlayer(): void {
  const root = document.getElementById('app')
  if (!root) return

  const params = new URLSearchParams(window.location.search)
  let pinnedScene = params.get('scene') || ''
  let pinnedReel = params.get('reel') || ''

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;width:100%;height:100%;background:#14171c;color:#e8e2d5;">
      <div style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:#1c1f26;border-bottom:1px solid #2b303c;font-size:12px;">
        <span style="font-weight:700;color:#d4a14c;letter-spacing:0.06em;">THE REEL</span>
        <span id="wk-scene" style="padding:2px 7px;border-radius:4px;background:rgba(212,161,76,0.15);color:#d4a14c;">current</span>
        <select id="wk-reel" style="background:#14171c;color:#e8e2d5;border:1px solid #343946;border-radius:4px;padding:2px 6px;font-size:12px;"></select>
        <div style="margin-left:auto;display:flex;gap:6px;">
          <button id="wk-free" style="padding:3px 9px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;cursor:pointer;font-size:12px;">Free Orbit</button>
          <button id="wk-director" style="padding:3px 9px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:12px;">Director Cut</button>
          <button id="wk-fs" style="padding:3px 9px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:12px;">⛶ Fullscreen</button>
        </div>
      </div>
      <div id="wk-stage" style="position:relative;flex:1 1 0;min-height:0;">
        <div id="wk-hud" style="position:absolute;top:10px;left:10px;padding:4px 10px;border-radius:999px;background:rgba(20,23,28,0.78);border:1px solid rgba(255,255,255,0.12);font-size:11px;pointer-events:none;">Free Orbit</div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:#1c1f26;border-top:1px solid #2b303c;font-size:12px;">
        <button id="wk-play" style="padding:4px 10px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;cursor:pointer;">⏸</button>
        <input id="wk-scrub" type="range" min="0" max="12" step="0.05" value="0" style="flex:1;accent-color:#d4a14c;cursor:pointer;" />
        <span id="wk-time" style="font-variant-numeric:tabular-nums;min-width:86px;text-align:right;">0.0s / 12.0s</span>
        <button id="wk-loop" style="padding:3px 8px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;cursor:pointer;">Loop</button>
        <button id="wk-tick" style="padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;" title="Toggle Stop-Motion tick (Smooth / 12 fps / 8 fps / 6 fps)">🎞 Smooth</button>
        <button id="wk-reset" style="padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;">Reset</button>
      </div>
    </div>
  `

  const stageEl = document.getElementById('wk-stage')!
  const sceneEl = document.getElementById('wk-scene')!
  const reelSel = document.getElementById('wk-reel') as HTMLSelectElement
  const hudEl = document.getElementById('wk-hud')!
  const playBtn = document.getElementById('wk-play') as HTMLButtonElement
  const scrubEl = document.getElementById('wk-scrub') as HTMLInputElement
  const timeEl = document.getElementById('wk-time')!
  const loopBtn = document.getElementById('wk-loop') as HTMLButtonElement
  const tickBtn = document.getElementById('wk-tick') as HTMLButtonElement
  const resetBtn = document.getElementById('wk-reset') as HTMLButtonElement
  const freeBtn = document.getElementById('wk-free') as HTMLButtonElement
  const dirBtn = document.getElementById('wk-director') as HTMLButtonElement
  const fsBtn = document.getElementById('wk-fs') as HTMLButtonElement

  let durationS = 12
  let playing = true
  let loop = true
  let mode: CameraMode = 'free'
  let loadedStamp = ''
  let loadedReelKey = ''
  let loadedStepKey = ''
  let loadedReelNamesKey = ''
  let pollSeq = 0

  const paintMode = (m: CameraMode) => {
    mode = m
    const activeStyle = 'border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;'
    const idleStyle = 'border:1px solid #343946;background:transparent;color:#e8e2d5;'
    freeBtn.style.cssText = `padding:3px 9px;border-radius:4px;cursor:pointer;font-size:12px;${m === 'free' ? activeStyle : idleStyle}`
    dirBtn.style.cssText = `padding:3px 9px;border-radius:4px;cursor:pointer;font-size:12px;${m === 'director' ? activeStyle : idleStyle}`
  }

  const stage = new ReelStage(stageEl, {
    onTimeUpdate: (t, shot) => {
      scrubEl.value = String(Math.min(durationS, t))
      timeEl.textContent = `${t.toFixed(1)}s / ${durationS.toFixed(1)}s`
      hudEl.textContent = mode === 'director' ? `🎬 ${shot ?? 'Director Cut'}` : '🌐 Free Orbit'
    },
    onCameraModeChange: paintMode,
    onPlayingChange: (p) => {
      playing = p
      playBtn.textContent = p ? '⏸' : '▶'
    },
  })

  playBtn.onclick = () => stage.setPlaying(!playing)
  scrubEl.oninput = () => stage.seek(Number(scrubEl.value))
  loopBtn.onclick = () => {
    loop = !loop
    stage.setLoop(loop)
    loopBtn.style.opacity = loop ? '1' : '0.45'
  }
  const tickModes: Array<{ label: string; fps: number | null }> = [
    { label: 'Smooth', fps: null },
    { label: '12 fps', fps: 12 },
    { label: '8 fps', fps: 8 },
    { label: '6 fps', fps: 6 },
  ]
  let tickIdx = 0
  const paintTick = (fps: number | null = tickModes[tickIdx]!.fps) => {
    tickBtn.textContent = `🎞 ${fps ? `${fps} fps` : 'Smooth'}`
    tickBtn.style.cssText = fps
      ? 'padding:3px 8px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;cursor:pointer;'
      : 'padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;'
  }
  tickBtn.onclick = () => {
    tickIdx = (tickIdx + 1) % tickModes.length
    const nextFps = tickModes[tickIdx]!.fps
    paintTick(nextFps)
    stage.setStepFps(nextFps)
  }
  resetBtn.onclick = () => stage.resetView()
  freeBtn.onclick = () => stage.setCameraMode('free')
  dirBtn.onclick = () => stage.setCameraMode('director')
  fsBtn.onclick = () => {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.()
    else void document.exitFullscreen?.()
  }
  reelSel.onchange = () => {
    pinnedReel = reelSel.value
    loadedReelKey = ''
    void poll()
  }

  const poll = async () => {
    const seq = ++pollSeq
    try {
      const q = new URLSearchParams()
      if (pinnedScene) q.set('scene', pinnedScene)
      if (pinnedReel) q.set('reel', pinnedReel)
      const res = await fetch(`/api/reel/state?${q.toString()}`, { cache: 'no-store' })
      if (!res.ok || seq !== pollSeq) return
      const payload = (await res.json()) as ReelStatePayload
      if (!payload.ok || seq !== pollSeq) return

      sceneEl.textContent = payload.scene
      document.title = `The Reel — ${payload.scene} (${payload.reel.name})`

      const names = [...new Set(['idle', ...payload.reels.map((r) => r.name), payload.reel.name])]
      const namesKey = names.join('\0')
      if (namesKey !== loadedReelNamesKey) {
        reelSel.innerHTML = names.map((n) => `<option value="${n}">${n}</option>`).join('')
        loadedReelNamesKey = namesKey
      }
      reelSel.value = payload.reel.name

      const stampKey = `${payload.scene}:${payload.buildStamp ?? 'none'}`
      if (payload.hasGlb && stampKey !== loadedStamp) {
        const glbRes = await fetch(
          `/api/reel/glb?scene=${encodeURIComponent(payload.scene)}&v=${encodeURIComponent(payload.buildStamp ?? '')}`,
          { cache: 'no-store' },
        )
        if (glbRes.ok && seq === pollSeq) {
          const buf = await glbRes.arrayBuffer()
          if (seq !== pollSeq) return
          await stage.loadGlb(buf)
          loadedStamp = stampKey
        }
      }

      if (seq !== pollSeq) return

      const r = payload.reel
      const reelKey = `${payload.scene}:${r.name}:${r.updatedAt}:${r.durationS}:${r.loop}:${r.cues.length}:${r.shots.length}:${r.stepFps ?? ''}:${r.bpm ?? ''}:${r.jitterMm ?? ''}:${r.jitterDeg ?? ''}`
      if (reelKey !== loadedReelKey) {
        durationS = r.durationS
        scrubEl.max = String(durationS)
        stage.setReel(r)
        const stepKey = `${r.name}:${r.stepFps ?? ''}`
        if (stepKey !== loadedStepKey) {
          loadedStepKey = stepKey
          const specFps = typeof r.stepFps === 'number' && r.stepFps > 0 ? r.stepFps : null
          const hit = tickModes.findIndex((m) => m.fps === specFps)
          tickIdx = hit >= 0 ? hit : 0
          paintTick(specFps)
        }
        loadedReelKey = reelKey
      }
    } catch {
      /* retry on next tick */
    }
  }

  void poll()
  window.setInterval(() => void poll(), 2000)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountStandalonePlayer)
} else {
  mountStandalonePlayer()
}
