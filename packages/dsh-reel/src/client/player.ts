/**
 * Standalone Live Director & Watch-Along Monitor served at `/api/reel/player`.
 * Bundled as IIFE (`lib/player.js`) with zero React/DSH externals so it can be
 * popped out beside DSH or locked on a second monitor.
 *
 * Designed to structure the Wunderkammer mental model with zero clutter:
 * - Unified Sprue (Model) | Reel (Cinema) switch in one pop-out window
 * - 🔗 Follow Agent toggle (default ON) auto-syncs to whichever scene & reel the agent edits
 * - Visual Shot rail + clickable reel_check pins + collapsible Actors / Shots / Cues tree
 * - 1-click Human-in-the-Loop pins (`📌 Pin @t` + `📷 Angle`) straight to chat composer / clipboard
 * - Live browser WebGL snapshot relay (<300 ms, 0 bytes disk growth) for `reel_preview`
 */
import { REEL_BACKGROUND_PRESETS, REEL_BACKGROUND_PRESET_LIST, resolveBackgroundSpec } from '../core/background.ts'
import { resolveShotWindow } from '../core/camera.ts'
import { computeSafeFrameGuide } from '../core/safe-frame.ts'
import { getActiveTextCardsAt } from '../core/text-cards.ts'
import {
  round1,
  type CameraMode,
  type ReelBackgroundPreset,
  type ReelBackgroundSpec,
  type ReelCheckReport,
  type ReelExportJob,
  type ReelStatePayload,
} from '../shared/types.ts'
import { ReelStage } from './stage.ts'

function sendTextToComposerOrClipboard(text: string): 'composer' | 'clipboard' {
  const tryDoc = (doc: Document | null | undefined): boolean => {
    if (!doc) return false
    try {
      const el = doc.querySelector<HTMLElement>('[data-composer-input]')
      if (!el) return false
      el.focus()
      if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
        const start = el.selectionStart ?? el.value.length
        const end = el.selectionEnd ?? el.value.length
        el.value = el.value.slice(0, start) + text + el.value.slice(end)
        el.selectionStart = el.selectionEnd = start + text.length
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      }
      if (typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, text)) {
        return true
      }
    } catch {
      /* cross-origin or detached opener */
    }
    return false
  }

  if (tryDoc(window.opener?.document) || tryDoc(document)) return 'composer'
  void navigator.clipboard?.writeText(text).catch(() => undefined)
  return 'clipboard'
}

const SHOT_COLORS = ['#d4a14c', '#5ea3d0', '#8bb96e', '#c97b84', '#9e84d6', '#d68952']

function mountStandalonePlayer(): void {
  const root = document.getElementById('app')
  if (!root) return

  const params = new URLSearchParams(window.location.search)
  let followAgent = params.get('follow') !== '0'
  let viewKind: 'reel' | 'sprue' = params.get('mode') === 'sprue' ? 'sprue' : 'reel'
  let pinnedScene = followAgent ? '' : (params.get('scene') || '')
  let pinnedReel = followAgent ? '' : (params.get('reel') || '')

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;width:100%;height:100%;background:#14171c;color:#e8e2d5;font-size:12px;">
      <!-- Top Logic Breadcrumb & Mode Bar -->
      <div style="display:flex;align-items:center;gap:6px;padding:7px 10px;background:#1c1f26;border-bottom:1px solid #2b303c;flex-wrap:wrap;">
        <span style="font-weight:700;color:#d4a14c;letter-spacing:0.06em;">WUNDERKAMMER</span>
        <div style="display:inline-flex;border:1px solid #343946;border-radius:4px;overflow:hidden;">
          <button id="wk-kind-sprue" style="padding:2px 8px;border:none;cursor:pointer;font-size:11px;">🧱 Sprue</button>
          <button id="wk-kind-reel" style="padding:2px 8px;border:none;cursor:pointer;font-size:11px;">🎬 Reel</button>
        </div>
        <button id="wk-follow" title="Auto-follow whichever scene & reel the agent updates" style="padding:2px 8px;border-radius:4px;cursor:pointer;font-size:11px;">🔗 Following Agent</button>
        <select id="wk-scene-sel" title="Active Scene" style="background:#14171c;color:#d4a14c;border:1px solid #343946;border-radius:4px;padding:2px 6px;font-size:11px;font-weight:600;max-width:190px;"></select>
        <select id="wk-reel" title="Active Reel" style="background:#14171c;color:#e8e2d5;border:1px solid #343946;border-radius:4px;padding:2px 6px;font-size:11px;max-width:160px;"></select>
        <span id="wk-activity" style="font-size:11px;color:#9aa3b2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px;"></span>
        <div style="margin-left:auto;display:flex;gap:5px;align-items:center;">
          <button id="wk-pin" title="Pin current timecode & shot straight into chat composer (or clipboard)" style="padding:3px 8px;border-radius:4px;border:1px solid #5ea3d0;background:rgba(94,163,208,0.16);color:#9ed0f0;cursor:pointer;font-size:11px;font-weight:600;">📌 Pin @t</button>
          <button id="wk-angle" title="Capture current Free-Orbit camera angle for the agent" style="padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">📷 Angle</button>
          <button id="wk-free" style="padding:3px 8px;border-radius:4px;cursor:pointer;font-size:11px;">Free Orbit</button>
          <button id="wk-director" style="padding:3px 8px;border-radius:4px;cursor:pointer;font-size:11px;">Director Cut</button>
          <button id="wk-struct-btn" style="padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">Structure ▾</button>
          <button id="wk-fs" style="padding:3px 7px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">⛶</button>
        </div>
      </div>

      <!-- Optional Escalating Compression Advisory Bar (shown only when scene has high mesh count) -->
      <div id="wk-comp-bar" style="display:none;align-items:center;gap:8px;padding:4px 10px;background:rgba(212,161,76,0.14);border-bottom:1px solid rgba(212,161,76,0.35);font-size:11px;">
        <span id="wk-comp-text"></span>
        <button id="wk-comp-apply" style="padding:2px 8px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.22);color:#d4a14c;cursor:pointer;font-size:11px;font-weight:600;">Compress Static</button>
        <button id="wk-comp-mute" style="padding:2px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">Mute (finish slow)</button>
      </div>

      <!-- Optional Production Horizon Strip (shown only when active chat has horizon or scene has resumable beats) -->
      <div id="wk-horizon-bar" style="display:none;align-items:center;gap:8px;padding:4px 10px;background:#191c22;border-bottom:1px solid #2b303c;font-size:11px;">
        <span id="wk-horizon-text" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></span>
        <button id="wk-horizon-approve" style="display:none;margin-left:auto;padding:2px 8px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.22);color:#d4a14c;cursor:pointer;font-size:11px;font-weight:600;">✓ Approve Dailies</button>
        <button id="wk-horizon-resume" style="display:none;margin-left:auto;padding:2px 8px;border-radius:4px;border:1px solid #5ea3d0;background:rgba(94,163,208,0.16);color:#9ed0f0;cursor:pointer;font-size:11px;font-weight:600;">Resume Horizon</button>
      </div>

      <!-- Main Body: 3D Stage + Optional Structured Logic Sidebar -->
      <div style="display:flex;flex:1 1 0;min-height:0;overflow:hidden;">
        <div id="wk-stage" style="position:relative;flex:1 1 0;min-width:0;min-height:0;">
          <svg id="wk-safeframe" style="display:none;position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;"></svg>
          <div id="wk-hud" style="position:absolute;top:10px;left:10px;padding:4px 10px;border-radius:999px;background:rgba(20,23,28,0.82);border:1px solid rgba(255,255,255,0.12);font-size:11px;pointer-events:none;z-index:3;">Free Orbit</div>
          <div id="wk-caption" style="display:none;position:absolute;bottom:14px;left:50%;transform:translateX(-50%);max-width:86%;padding:6px 12px;border-radius:6px;background:rgba(14,17,22,0.86);border:1px solid rgba(212,161,76,0.45);color:#f5efe2;font-size:13px;font-weight:600;text-align:center;white-space:pre-line;pointer-events:none;z-index:3;"></div>
          <div id="wk-toast" style="display:none;position:absolute;bottom:12px;left:50%;transform:translateX(-50%);padding:5px 12px;border-radius:999px;background:rgba(20,23,28,0.92);border:1px solid #d4a14c;color:#f3ddb1;font-size:11px;pointer-events:none;z-index:4;"></div>
        </div>
        <div id="wk-drawer" style="display:none;width:270px;flex-shrink:0;border-left:1px solid #2b303c;background:#191c22;flex-direction:column;overflow:hidden;">
          <div style="display:flex;border-bottom:1px solid #2b303c;background:#1f232b;">
            <button id="wk-tab-actors" style="flex:1;padding:6px 4px;border:none;cursor:pointer;font-size:11px;">Actors</button>
            <button id="wk-tab-shots" style="flex:1;padding:6px 4px;border:none;cursor:pointer;font-size:11px;">Shots</button>
            <button id="wk-tab-cues" style="flex:1;padding:6px 4px;border:none;cursor:pointer;font-size:11px;">Cues</button>
          </div>
          <div id="wk-drawer-body" style="flex:1 1 0;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:5px;"></div>
        </div>
      </div>

      <!-- Visual Shot Rail + Transport Bar (hidden in Sprue static mode) -->
      <div id="wk-transport-wrap" style="display:flex;flex-direction:column;background:#1c1f26;border-top:1px solid #2b303c;">
        <div id="wk-shot-rail" style="display:none;position:relative;height:20px;margin:5px 12px 0 12px;background:#14171c;border:1px solid #2b303c;border-radius:4px;overflow:hidden;"></div>
        <div style="display:flex;align-items:center;gap:8px;padding:7px 12px;font-size:12px;">
          <button id="wk-play" style="padding:4px 10px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;cursor:pointer;">⏸</button>
          <input id="wk-scrub" type="range" min="0" max="12" step="0.05" value="0" style="flex:1;accent-color:#d4a14c;cursor:pointer;" />
          <span id="wk-time" style="font-variant-numeric:tabular-nums;min-width:86px;text-align:right;">0.0s / 12.0s</span>
          <button id="wk-loop" style="padding:3px 8px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;cursor:pointer;font-size:11px;">Loop</button>
          <button id="wk-tick" style="padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;" title="Toggle Stop-Motion tick">🎞 Smooth</button>
          <select id="wk-bg" title="World Skydome backdrop (all reels in scene; Three.js & Blender World)" style="background:#14171c;color:#e8e2d5;border:1px solid #343946;border-radius:4px;padding:3px 6px;font-size:11px;cursor:pointer;"></select>
          <button id="wk-grid" title="Toggle floor matrix grid" style="padding:3px 7px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">▦</button>
          <input id="wk-bg-file" type="file" accept=".png,.jpg,.jpeg,.webp,.hdr" style="display:none;" />
          <button id="wk-bg-upload" title="Upload 360° equirectangular panorama (.png/.jpg/.webp/.hdr)" style="padding:3px 7px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">🖼 360°</button>
          <button id="wk-safeframe-btn" title="Toggle 9:16 center-third Dual-Delivery safe-frame guides" style="padding:3px 7px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">📱 9:16</button>
          <button id="wk-check" style="padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">Check</button>
          <button id="wk-rec" title="Instant 1× real-time GPU WebGL recording (.webm)" style="padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">⚡ Rec</button>
          <button id="wk-export-dev" title="Toggle CPU (GPU-safe) vs hardware GPU export rendering" style="padding:3px 7px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">CPU</button>
          <select id="wk-export-prof" title="MP4 export resolution & Blender EEVEE quality" style="background:#14171c;color:#e8e2d5;border:1px solid #343946;border-radius:4px;padding:3px 6px;font-size:11px;cursor:pointer;">
            <option value="480p-draft">480p Draft</option>
            <option value="720p-standard" selected>720p Std</option>
            <option value="1080p-standard">1080p Std</option>
            <option value="1080p-cinema">1080p Cinema</option>
          </select>
          <button id="wk-export" title="Export Director Cut MP4 (Blender EEVEE + Skydome + FFmpeg)" style="padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">🎬 MP4</button>
          <a id="wk-export-dl" style="display:none;padding:3px 8px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;text-decoration:none;font-size:11px;font-weight:600;">⬇ MP4</a>
          <a id="wk-export-srt" style="display:none;padding:3px 7px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;text-decoration:none;font-size:11px;">⬇ .srt</a>
          <a id="wk-export-json" style="display:none;padding:3px 7px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;text-decoration:none;font-size:11px;">⬇ .json</a>
          <button id="wk-reset" style="padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;">Reset</button>
        </div>
      </div>
    </div>
  `

  const stageEl = document.getElementById('wk-stage')!
  const safeFrameSvg = document.getElementById('wk-safeframe') as unknown as SVGSVGElement
  const safeFrameBtn = document.getElementById('wk-safeframe-btn') as HTMLButtonElement
  const captionEl = document.getElementById('wk-caption')!
  const kindSprueBtn = document.getElementById('wk-kind-sprue') as HTMLButtonElement
  const kindReelBtn = document.getElementById('wk-kind-reel') as HTMLButtonElement
  const followBtn = document.getElementById('wk-follow') as HTMLButtonElement
  const sceneSel = document.getElementById('wk-scene-sel') as HTMLSelectElement
  const reelSel = document.getElementById('wk-reel') as HTMLSelectElement
  const activityEl = document.getElementById('wk-activity')!
  const pinBtn = document.getElementById('wk-pin') as HTMLButtonElement
  const angleBtn = document.getElementById('wk-angle') as HTMLButtonElement
  const hudEl = document.getElementById('wk-hud')!
  const toastEl = document.getElementById('wk-toast')!
  const compBar = document.getElementById('wk-comp-bar')!
  const compText = document.getElementById('wk-comp-text')!
  const compApplyBtn = document.getElementById('wk-comp-apply') as HTMLButtonElement
  const compMuteBtn = document.getElementById('wk-comp-mute') as HTMLButtonElement
  const horizonBar = document.getElementById('wk-horizon-bar')!
  const horizonText = document.getElementById('wk-horizon-text')!
  const horizonApproveBtn = document.getElementById('wk-horizon-approve') as HTMLButtonElement
  const horizonResumeBtn = document.getElementById('wk-horizon-resume') as HTMLButtonElement
  let lastWrightSessionId: string | null = null
  let lastWrightResumeScene: string | null = null
  const drawerEl = document.getElementById('wk-drawer')!
  const drawerBody = document.getElementById('wk-drawer-body')!
  const structBtn = document.getElementById('wk-struct-btn') as HTMLButtonElement
  const tabActors = document.getElementById('wk-tab-actors') as HTMLButtonElement
  const tabShots = document.getElementById('wk-tab-shots') as HTMLButtonElement
  const tabCues = document.getElementById('wk-tab-cues') as HTMLButtonElement
  const transportWrap = document.getElementById('wk-transport-wrap')!
  const shotRail = document.getElementById('wk-shot-rail')!
  const playBtn = document.getElementById('wk-play') as HTMLButtonElement
  const scrubEl = document.getElementById('wk-scrub') as HTMLInputElement
  const timeEl = document.getElementById('wk-time')!
  const loopBtn = document.getElementById('wk-loop') as HTMLButtonElement
  const tickBtn = document.getElementById('wk-tick') as HTMLButtonElement
  const bgSel = document.getElementById('wk-bg') as HTMLSelectElement
  const gridBtn = document.getElementById('wk-grid') as HTMLButtonElement
  const bgFileEl = document.getElementById('wk-bg-file') as HTMLInputElement
  const bgUploadBtn = document.getElementById('wk-bg-upload') as HTMLButtonElement
  const checkBtn = document.getElementById('wk-check') as HTMLButtonElement
  const recBtn = document.getElementById('wk-rec') as HTMLButtonElement
  const exportDevBtn = document.getElementById('wk-export-dev') as HTMLButtonElement
  const exportProfSel = document.getElementById('wk-export-prof') as HTMLSelectElement
  const exportBtn = document.getElementById('wk-export') as HTMLButtonElement
  const exportDlLink = document.getElementById('wk-export-dl') as HTMLAnchorElement
  const exportSrtLink = document.getElementById('wk-export-srt') as HTMLAnchorElement
  const exportJsonLink = document.getElementById('wk-export-json') as HTMLAnchorElement
  const resetBtn = document.getElementById('wk-reset') as HTMLButtonElement
  const freeBtn = document.getElementById('wk-free') as HTMLButtonElement
  const dirBtn = document.getElementById('wk-director') as HTMLButtonElement
  const fsBtn = document.getElementById('wk-fs') as HTMLButtonElement

  let durationS = 12
  let currentT = 0
  let currentShotId: string | null = null
  let playing = viewKind === 'reel'
  let loop = true
  let mode: CameraMode = 'free'
  let loadedStamp = ''
  let loadedReelKey = ''
  let loadedStepKey = ''
  let loadedReelNamesKey = ''
  let loadedScenesKey = ''
  let lastPayload: ReelStatePayload | null = null
  let lastCheck: ReelCheckReport | null = null
  let drawerOpen = false
  let drawerTab: 'actors' | 'shots' | 'cues' = 'actors'
  let pollSeq = 0
  let toastTimer = 0
  let snapBusy = false

  const showToast = (msg: string) => {
    toastEl.textContent = msg
    toastEl.style.display = 'block'
    window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      toastEl.style.display = 'none'
    }, 2600)
  }

  const paintKind = () => {
    const active = 'background:rgba(212,161,76,0.22);color:#d4a14c;font-weight:600;'
    const idle = 'background:transparent;color:#9aa3b2;font-weight:400;'
    kindSprueBtn.style.cssText = `padding:2px 8px;border:none;cursor:pointer;font-size:11px;${viewKind === 'sprue' ? active : idle}`
    kindReelBtn.style.cssText = `padding:2px 8px;border:none;cursor:pointer;font-size:11px;${viewKind === 'reel' ? active : idle}`
    reelSel.style.display = viewKind === 'reel' ? 'inline-block' : 'none'
    dirBtn.style.display = viewKind === 'reel' ? 'inline-block' : 'none'
    transportWrap.style.display = viewKind === 'reel' ? 'flex' : 'none'
  }

  const paintFollow = () => {
    followBtn.textContent = followAgent ? '🔗 Following Agent' : '📌 Pinned'
    followBtn.style.cssText = followAgent
      ? 'padding:2px 8px;border-radius:4px;border:1px solid #8bb96e;background:rgba(139,185,110,0.18);color:#b7df9c;cursor:pointer;font-size:11px;font-weight:600;'
      : 'padding:2px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#9aa3b2;cursor:pointer;font-size:11px;'
  }

  const paintMode = (m: CameraMode) => {
    mode = m
    const activeStyle = 'border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;'
    const idleStyle = 'border:1px solid #343946;background:transparent;color:#e8e2d5;'
    freeBtn.style.cssText = `padding:3px 8px;border-radius:4px;cursor:pointer;font-size:11px;${m === 'free' ? activeStyle : idleStyle}`
    dirBtn.style.cssText = `padding:3px 8px;border-radius:4px;cursor:pointer;font-size:11px;${m === 'director' ? activeStyle : idleStyle}`
  }

  let safeFrameUserPref: boolean | null = null
  try {
    const savedSf = globalThis.localStorage?.getItem('wunderkammer.reel.player.safeFrame')
    if (savedSf === '1') safeFrameUserPref = true
    else if (savedSf === '0') safeFrameUserPref = false
  } catch {
    /* ignore */
  }
  const isSafeFrameActive = () =>
    safeFrameUserPref !== null ? safeFrameUserPref : lastPayload?.reel?.safeFrame === '9:16'
  const paintSafeFrame = () => {
    const on = isSafeFrameActive()
    safeFrameBtn.style.borderColor = on ? '#d4a14c' : '#343946'
    safeFrameBtn.style.background = on ? 'rgba(212,161,76,0.2)' : 'transparent'
    safeFrameBtn.style.color = on ? '#d4a14c' : '#e8e2d5'
    if (!on) {
      safeFrameSvg.style.display = 'none'
      return
    }
    const w = stageEl.clientWidth
    const h = stageEl.clientHeight
    if (w <= 20 || h <= 20) return
    const g = computeSafeFrameGuide(w, h)
    const rightX = g.cropX + g.cropW
    const rightW = Math.max(0, w - rightX)
    safeFrameSvg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    safeFrameSvg.innerHTML =
      (g.cropX > 0
        ? `<rect x="0" y="0" width="${g.cropX}" height="${h}" fill="rgba(10,12,16,0.24)"/>` +
          `<rect x="${rightX}" y="0" width="${rightW}" height="${h}" fill="rgba(10,12,16,0.24)"/>`
        : '') +
      `<line x1="${g.cropX}" y1="${g.cropY}" x2="${g.cropX}" y2="${g.cropY + g.cropH}" stroke="rgba(212,161,76,0.92)" stroke-width="1.5" stroke-dasharray="6 4"/>` +
      `<line x1="${rightX}" y1="${g.cropY}" x2="${rightX}" y2="${g.cropY + g.cropH}" stroke="rgba(212,161,76,0.92)" stroke-width="1.5" stroke-dasharray="6 4"/>` +
      `<line x1="${g.cropX + 4}" y1="${g.topSafeY}" x2="${rightX - 4}" y2="${g.topSafeY}" stroke="rgba(212,161,76,0.45)" stroke-width="1" stroke-dasharray="3 4"/>` +
      `<line x1="${g.cropX + 4}" y1="${g.bottomSafeY}" x2="${rightX - 4}" y2="${g.bottomSafeY}" stroke="rgba(212,161,76,0.45)" stroke-width="1" stroke-dasharray="3 4"/>` +
      `<rect x="${g.cropX + (g.cropW - 36) * 0.5}" y="${g.cropY + 8}" width="36" height="17" rx="3" fill="rgba(20,23,28,0.82)"/>` +
      `<text x="${g.cropX + g.cropW * 0.5}" y="${g.cropY + 20}" text-anchor="middle" fill="#d4a14c" font-size="10" font-family="ui-monospace, monospace" font-weight="700">9:16</text>`
    safeFrameSvg.style.display = 'block'
  }
  safeFrameBtn.onclick = () => {
    safeFrameUserPref = !isSafeFrameActive()
    try {
      globalThis.localStorage?.setItem('wunderkammer.reel.player.safeFrame', safeFrameUserPref ? '1' : '0')
    } catch {
      /* ignore */
    }
    paintSafeFrame()
  }
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => paintSafeFrame()).observe(stageEl)
  }
  paintSafeFrame()

  const stage = new ReelStage(stageEl, {
    onTimeUpdate: (t, shot) => {
      currentT = t
      currentShotId = shot
      scrubEl.value = String(Math.min(durationS, t))
      timeEl.textContent = `${t.toFixed(1)}s / ${durationS.toFixed(1)}s`
      if (viewKind === 'sprue') {
        hudEl.textContent = `🧱 Sprue · ${lastPayload?.scene ?? 'current'}`
        captionEl.style.display = 'none'
      } else {
        hudEl.textContent = mode === 'director' ? `🎬 ${shot ?? 'Director Cut'}` : `🌐 Free Orbit · t=${t.toFixed(1)}s`
        const activeCards = lastPayload?.reel ? getActiveTextCardsAt(lastPayload.reel, t) : []
        if (activeCards.length > 0) {
          captionEl.textContent = activeCards.map((c) => c.text).join('\n')
          captionEl.style.display = 'block'
        } else {
          captionEl.style.display = 'none'
        }
      }
    },
    onCameraModeChange: paintMode,
    onPlayingChange: (p) => {
      playing = p
      playBtn.textContent = p ? '⏸' : '▶'
    },
  })

  const renderShotRail = () => {
    const r = lastPayload?.reel
    if (!r || (r.shots.length === 0 && !(lastCheck && lastCheck.findings.length > 0))) {
      shotRail.style.display = 'none'
      return
    }
    shotRail.style.display = 'block'
    shotRail.innerHTML = ''
    const dur = Math.max(0.1, r.durationS)
    r.shots.forEach((sh, i) => {
      if (sh.muted) return
      const [t0, t1] = resolveShotWindow(sh, r)
      const leftPct = Math.max(0, Math.min(100, (t0 / dur) * 100))
      const widthPct = Math.max(2, Math.min(100 - leftPct, ((t1 - t0) / dur) * 100))
      const btn = document.createElement('button')
      btn.textContent = sh.id
      btn.title = `${sh.id}: ${sh.move} (${round1(t0)}–${round1(t1)}s)`
      btn.style.cssText = `position:absolute;top:0;bottom:0;left:${leftPct}%;width:${widthPct}%;border:none;border-right:1px solid #14171c;background:${SHOT_COLORS[i % SHOT_COLORS.length]}33;color:#f0eadc;font-size:10px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 4px;`
      btn.onclick = () => {
        stage.seek(t0)
        stage.setCameraMode('director')
      }
      shotRail.appendChild(btn)
    })
    for (const f of lastCheck?.findings ?? []) {
      const pct = Math.max(0, Math.min(99, (f.tS / dur) * 100))
      const pin = document.createElement('button')
      pin.textContent = f.severity === 'error' ? '✕' : '!'
      pin.title = `[${f.kind} @ ${f.tS}s] ${f.message}`
      pin.style.cssText = `position:absolute;top:1px;bottom:1px;left:${pct}%;width:14px;transform:translateX(-50%);border:none;border-radius:3px;background:${f.severity === 'error' ? '#ef4444' : '#eab308'};color:#14171c;font-size:9px;font-weight:700;cursor:pointer;`
      pin.onclick = () => {
        stage.seek(f.tS)
        showToast(`[${f.kind}] ${f.message}`)
      }
      shotRail.appendChild(pin)
    }
  }

  const renderDrawer = () => {
    drawerEl.style.display = drawerOpen ? 'flex' : 'none'
    const tabStyle = (active: boolean) =>
      `flex:1;padding:6px 4px;border:none;cursor:pointer;font-size:11px;border-bottom:2px solid ${active ? '#d4a14c' : 'transparent'};background:${active ? 'rgba(212,161,76,0.12)' : 'transparent'};color:${active ? '#d4a14c' : '#9aa3b2'};font-weight:${active ? 600 : 400};`
    tabActors.style.cssText = tabStyle(drawerTab === 'actors')
    tabShots.style.cssText = tabStyle(drawerTab === 'shots')
    tabCues.style.cssText = tabStyle(drawerTab === 'cues')

    const actors = lastPayload?.cast?.actors ?? []
    const shots = lastPayload?.reel.shots ?? []
    const cues = lastPayload?.reel.cues ?? []
    tabActors.textContent = `Actors (${actors.length})`
    tabShots.textContent = `Shots (${shots.length})`
    tabCues.textContent = `Cues (${cues.length})`
    if (!drawerOpen) return

    drawerBody.innerHTML = ''
    if (drawerTab === 'actors') {
      if (actors.length === 0) {
        drawerBody.innerHTML = '<div style="opacity:0.6;">No actors loaded yet.</div>'
        return
      }
      for (const a of actors) {
        const row = document.createElement('button')
        const minZ = Math.round(a.bboxMm.min[2])
        const hMm = Math.round(a.sizeMm[2])
        row.style.cssText = 'text-align:left;padding:5px 7px;border-radius:4px;border:1px solid #2b303c;background:#14171c;color:#e8e2d5;cursor:pointer;font-size:11px;display:flex;flex-direction:column;gap:2px;'
        row.innerHTML = `<span style="font-weight:600;color:#e8e2d5;overflow:hidden;text-overflow:ellipsis;">${a.name}</span><span style="font-size:10px;color:#9aa3b2;">${a.meshCount} meshes · H=${hMm}mm · minZ=${minZ}mm${a.joints.length ? ` · ${a.joints.length} joints` : ''}</span>`
        row.onclick = () => {
          stage.focusActor(a.name)
          showToast(`Focused ${a.name} (minZ=${minZ}mm)`)
        }
        drawerBody.appendChild(row)
      }
    } else if (drawerTab === 'shots') {
      if (shots.length === 0) {
        drawerBody.innerHTML = '<div style="opacity:0.6;">No camera shots in this reel yet.</div>'
        return
      }
      for (const sh of shots) {
        const [t0, t1] = resolveShotWindow(sh, lastPayload!.reel)
        const row = document.createElement('button')
        row.style.cssText = `text-align:left;padding:5px 7px;border-radius:4px;border:1px solid #2b303c;background:#14171c;color:#e8e2d5;cursor:pointer;font-size:11px;opacity:${sh.muted ? 0.45 : 1};`
        row.innerHTML = `<div style="font-weight:600;color:#d4a14c;">🎬 ${sh.id} · ${round1(t0)}–${round1(t1)}s</div><div style="font-size:10px;color:#9aa3b2;">${sh.move} · ${sh.framing ?? 'medium'} · ${sh.lensMm ?? 35}mm → ${Array.isArray(sh.subject) ? '[pt]' : sh.subject}</div>`
        row.onclick = () => {
          stage.seek(t0)
          stage.setCameraMode('director')
        }
        drawerBody.appendChild(row)
      }
    } else {
      if (cues.length === 0) {
        drawerBody.innerHTML = '<div style="opacity:0.6;">No motion cues in this reel yet.</div>'
        return
      }
      for (const c of cues) {
        const row = document.createElement('div')
        row.style.cssText = `padding:5px 7px;border-radius:4px;border:1px solid #2b303c;background:#14171c;font-size:11px;opacity:${c.muted ? 0.45 : 1};`
        const tgt = c.verb === 'hand_lock' ? `${c.from ?? ''} ↔ ${Array.isArray(c.to) ? '[pt]' : (c.to ?? '')}` : (c.target ?? c.actor ?? '')
        row.innerHTML = `<div style="font-weight:600;">${c.id} <span style="color:#d4a14c;">${c.verb}</span></div><div style="font-size:10px;color:#9aa3b2;overflow:hidden;text-overflow:ellipsis;">→ ${tgt}</div>`
        drawerBody.appendChild(row)
      }
    }
  }

  kindSprueBtn.onclick = () => {
    viewKind = 'sprue'
    stage.setPlaying(false)
    stage.seek(0)
    stage.setCameraMode('free')
    paintKind()
  }
  kindReelBtn.onclick = () => {
    viewKind = 'reel'
    stage.setPlaying(true)
    paintKind()
  }
  followBtn.onclick = () => {
    followAgent = !followAgent
    if (followAgent) {
      pinnedScene = ''
      pinnedReel = ''
    } else if (lastPayload) {
      pinnedScene = lastPayload.scene
      pinnedReel = lastPayload.reel.name
    }
    paintFollow()
    void poll()
  }
  sceneSel.onchange = () => {
    followAgent = false
    pinnedScene = sceneSel.value
    pinnedReel = ''
    loadedReelKey = ''
    paintFollow()
    void poll()
  }
  reelSel.onchange = () => {
    followAgent = false
    pinnedReel = reelSel.value
    loadedReelKey = ''
    paintFollow()
    void poll()
  }
  structBtn.onclick = () => {
    drawerOpen = !drawerOpen
    structBtn.textContent = drawerOpen ? 'Structure ▴' : 'Structure ▾'
    renderDrawer()
  }
  tabActors.onclick = () => { drawerTab = 'actors'; renderDrawer() }
  tabShots.onclick = () => { drawerTab = 'shots'; renderDrawer() }
  tabCues.onclick = () => { drawerTab = 'cues'; renderDrawer() }

  pinBtn.onclick = () => {
    const sc = lastPayload?.scene ?? 'current'
    const rl = lastPayload?.reel.name ?? 'idle'
    const shotTag = currentShotId ? ` @shot:${currentShotId}` : ''
    const ref = viewKind === 'sprue'
      ? `@scene:${sc} `
      : `@scene:${sc} @reel:${rl} @t:${currentT.toFixed(1)}s${shotTag} `
    const dest = sendTextToComposerOrClipboard(ref)
    showToast(dest === 'composer' ? `Inserted ${ref.trim()} into chat` : `Copied ${ref.trim()}`)
  }

  angleBtn.onclick = () => {
    const h = stage.getCameraHint()
    const ref = `@camera(az:${h.azimuthDeg}deg el:${h.elevationDeg}deg lens:${h.lensMm}mm eye:[${h.eyeMm.join(',')}] target:[${h.targetMm.join(',')}]) `
    const dest = sendTextToComposerOrClipboard(ref)
    showToast(dest === 'composer' ? 'Inserted camera angle into chat' : 'Copied camera angle to clipboard')
  }

  compApplyBtn.onclick = async () => {
    compApplyBtn.disabled = true
    compApplyBtn.textContent = 'Compressing…'
    try {
      const res = await fetch('/api/sprue/compress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'apply' }),
      })
      const j = (await res.json()) as { ok?: boolean; fromMeshes?: number; toMeshes?: number }
      if (j.ok) {
        showToast(`Compressed ${j.fromMeshes} → ${j.toMeshes} meshes`)
        loadedStamp = ''
        void poll()
      }
    } finally {
      compApplyBtn.disabled = false
      compApplyBtn.textContent = 'Compress Static'
    }
  }

  compMuteBtn.onclick = async () => {
    await fetch('/api/sprue/compress', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'mute' }),
    })
    compBar.style.display = 'none'
    showToast('Muted slow-scene reminders for this scene')
  }

  horizonApproveBtn.onclick = async () => {
    horizonApproveBtn.disabled = true
    try {
      const res = await fetch('/api/wright/horizon/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: lastWrightSessionId ?? undefined }),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (data.ok) {
        showToast('Dailies gate approved')
        void poll()
      } else {
        showToast(data.error ?? 'Approve failed')
      }
    } finally {
      horizonApproveBtn.disabled = false
    }
  }

  horizonResumeBtn.onclick = async () => {
    horizonResumeBtn.disabled = true
    try {
      const res = await fetch('/api/wright/horizon/resume', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: lastWrightSessionId ?? undefined,
          scene: lastWrightResumeScene ?? lastPayload?.scene ?? undefined,
        }),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (data.ok) {
        showToast('Resumed scene horizon into active chat')
        void poll()
      } else {
        showToast(data.error ?? 'Resume failed')
      }
    } finally {
      horizonResumeBtn.disabled = false
    }
  }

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
      ? 'padding:3px 8px;border-radius:4px;border:1px solid #d4a14c;background:rgba(212,161,76,0.2);color:#d4a14c;cursor:pointer;font-size:11px;'
      : 'padding:3px 8px;border-radius:4px;border:1px solid #343946;background:transparent;color:#e8e2d5;cursor:pointer;font-size:11px;'
  }
  tickBtn.onclick = () => {
    tickIdx = (tickIdx + 1) % tickModes.length
    const nextFps = tickModes[tickIdx]!.fps
    paintTick(nextFps)
    stage.setStepFps(nextFps)
  }
  checkBtn.onclick = async () => {
    if (!lastPayload) return
    const res = await fetch(
      `/api/reel/check?scene=${encodeURIComponent(lastPayload.scene)}&reel=${encodeURIComponent(lastPayload.activeReel)}`,
      { cache: 'no-store' },
    )
    if (res.ok) {
      lastCheck = (await res.json()) as ReelCheckReport
      renderShotRail()
      showToast(`Check (${lastCheck.elapsedMs}ms): ${lastCheck.errorCount} err, ${lastCheck.warnCount} warn`)
    }
  }
  resetBtn.onclick = () => stage.resetView()
  freeBtn.onclick = () => stage.setCameraMode('free')
  dirBtn.onclick = () => stage.setCameraMode('director')

  bgSel.innerHTML = REEL_BACKGROUND_PRESET_LIST.map((p) => `<option value="${p.id}">☀ ${p.shortLabel}</option>`).join('')
  let currentBg: ReelBackgroundSpec = { ...REEL_BACKGROUND_PRESETS.workshop_grid }
  const paintBgControls = (bg: ReelBackgroundSpec) => {
    currentBg = bg
    const presetVal = bg.preset ?? (bg.mode === 'grid' ? 'workshop_grid' : '')
    if (presetVal && [...bgSel.options].some((o) => o.value === presetVal)) {
      bgSel.value = presetVal
    }
    const on = Boolean(bg.showGrid)
    gridBtn.style.borderColor = on ? '#d4a14c' : '#343946'
    gridBtn.style.background = on ? 'rgba(212,161,76,0.2)' : 'transparent'
    gridBtn.style.color = on ? '#d4a14c' : '#e8e2d5'
  }
  const persistBg = async (nextBg: ReelBackgroundSpec) => {
    stage.setBackground(nextBg)
    paintBgControls(nextBg)
    if (!lastPayload) return
    try {
      await fetch('/api/reel/background', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scene: lastPayload.scene, reel: lastPayload.activeReel, background: nextBg, scope: 'scene' }),
      })
      showToast(`Skydome: ${nextBg.preset ?? nextBg.mode}`)
    } catch {
      /* ignore transient error */
    }
  }
  bgSel.onchange = () => {
    const base = REEL_BACKGROUND_PRESETS[bgSel.value as ReelBackgroundPreset]
    if (base) void persistBg({ ...base })
  }
  gridBtn.onclick = () => {
    void persistBg({ ...currentBg, showGrid: !currentBg.showGrid })
  }
  bgUploadBtn.onclick = () => bgFileEl.click()
  bgFileEl.onchange = async () => {
    const file = bgFileEl.files?.[0]
    bgFileEl.value = ''
    if (!file || !lastPayload) return
    showToast(`Uploading 360° skydome (${file.name})…`)
    try {
      const buf = await file.arrayBuffer()
      const bytes = new Uint8Array(buf)
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      }
      const res = await fetch('/api/reel/background/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          scene: lastPayload.scene,
          reel: lastPayload.activeReel,
          scope: 'scene',
          filename: file.name,
          dataBase64: btoa(bin),
        }),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (!data.ok) showToast(data.error ?? '360° upload failed')
      else {
        loadedReelKey = ''
        showToast(`360° Skydome active: ${file.name}`)
        void poll()
      }
    } catch {
      showToast('360° upload failed')
    }
  }
  paintBgControls(currentBg)

  let recRunning = false
  recBtn.onclick = async () => {
    if (recRunning) {
      stage.cancelRecording()
      return
    }
    if (!lastPayload) return
    recRunning = true
    recBtn.textContent = '⏺ 0% ✕'
    recBtn.style.borderColor = '#d4a14c'
    recBtn.style.background = 'rgba(212,161,76,0.2)'
    recBtn.style.color = '#d4a14c'
    showToast(`Recording live 1× WebGL (${lastPayload.reel.durationS}s)…`)
    try {
      const blob = await stage.recordReelWebm({
        onProgress: (pct) => {
          recBtn.textContent = `⏺ ${pct}% ✕`
        },
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${lastPayload.scene}-${lastPayload.activeReel}-live.webm`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
      showToast(`Live WebM saved (${(blob.size / (1024 * 1024)).toFixed(1)} MB)`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Recording stopped')
    } finally {
      recRunning = false
      recBtn.textContent = '⚡ Rec'
      recBtn.style.borderColor = '#343946'
      recBtn.style.background = 'transparent'
      recBtn.style.color = '#e8e2d5'
    }
  }

  let exportDevice: 'cpu' | 'gpu' = 'cpu'
  try {
    const savedDev = globalThis.localStorage?.getItem('wunderkammer.reel.player.exportDevice')
    if (savedDev === 'gpu') exportDevice = 'gpu'
    const savedProf = globalThis.localStorage?.getItem('wunderkammer.reel.player.exportProfile')
    if (savedProf && ['480p-draft', '720p-standard', '1080p-standard', '1080p-cinema'].includes(savedProf)) {
      exportProfSel.value = savedProf
    }
  } catch {
    /* ignore */
  }
  const paintExportDevice = () => {
    exportDevBtn.textContent = exportDevice === 'gpu' ? '⚡ GPU' : 'CPU'
    exportDevBtn.style.borderColor = exportDevice === 'gpu' ? '#d4a14c' : '#343946'
    exportDevBtn.style.background = exportDevice === 'gpu' ? 'rgba(212,161,76,0.2)' : 'transparent'
    exportDevBtn.style.color = exportDevice === 'gpu' ? '#d4a14c' : '#e8e2d5'
    exportDevBtn.title =
      exportDevice === 'gpu'
        ? 'GPU hardware render ON (20–50× faster; click to switch back to CPU GPU-safe)'
        : 'CPU GPU-safe mode ON (click to enable fast hardware GPU rendering when VRAM is free)'
  }
  paintExportDevice()
  exportDevBtn.onclick = () => {
    exportDevice = exportDevice === 'gpu' ? 'cpu' : 'gpu'
    if (exportDevice === 'gpu' && exportProfSel.value === '480p-draft') {
      exportProfSel.value = '1080p-standard'
    } else if (exportDevice === 'cpu' && (exportProfSel.value === '1080p-cinema' || exportProfSel.value === '1080p-standard')) {
      exportProfSel.value = '480p-draft'
    }
    try {
      globalThis.localStorage?.setItem('wunderkammer.reel.player.exportDevice', exportDevice)
      globalThis.localStorage?.setItem('wunderkammer.reel.player.exportProfile', exportProfSel.value)
    } catch {
      /* ignore */
    }
    paintExportDevice()
  }
  exportProfSel.onchange = () => {
    try {
      globalThis.localStorage?.setItem('wunderkammer.reel.player.exportProfile', exportProfSel.value)
    } catch {
      /* ignore */
    }
  }

  let activeExportJob: ReelExportJob | null = null
  let exportPollTimer = 0
  const paintExportControls = (job: ReelExportJob | null) => {
    activeExportJob = job
    const running = Boolean(job && (job.status === 'queued' || job.status === 'rendering' || job.status === 'encoding'))
    if (running && job) {
      exportBtn.textContent = `⏳ ${job.progressPct}%${job.etaMs ? ` · ${Math.ceil(job.etaMs / 1000)}s` : ''} ✕`
      exportBtn.style.borderColor = '#d4a14c'
      exportBtn.style.background = 'rgba(212,161,76,0.2)'
      exportBtn.style.color = '#d4a14c'
      exportDlLink.style.display = 'none'
      exportSrtLink.style.display = 'none'
      exportJsonLink.style.display = 'none'
    } else {
      exportBtn.textContent = '🎬 MP4'
      exportBtn.style.borderColor = '#343946'
      exportBtn.style.background = 'transparent'
      exportBtn.style.color = '#e8e2d5'
      if (job?.status === 'done' && job.downloadUrl) {
        exportDlLink.href = job.downloadUrl
        exportDlLink.download = job.filename ?? 'director-cut.mp4'
        exportDlLink.style.display = 'inline-block'
        if (job.sidecars?.srtDownloadUrl) {
          exportSrtLink.href = job.sidecars.srtDownloadUrl
          exportSrtLink.download = job.sidecars.srtFilename ?? 'text-cards.srt'
          exportSrtLink.style.display = 'inline-block'
        } else {
          exportSrtLink.style.display = 'none'
        }
        if (job.sidecars?.jsonDownloadUrl) {
          exportJsonLink.href = job.sidecars.jsonDownloadUrl
          exportJsonLink.download = job.sidecars.jsonFilename ?? 'text-cards.json'
          exportJsonLink.style.display = 'inline-block'
        } else {
          exportJsonLink.style.display = 'none'
        }
      }
    }
  }
  const pollExportJob = async (id: string) => {
    try {
      const res = await fetch(`/api/reel/export/status?id=${encodeURIComponent(id)}`, { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { ok: boolean; job: ReelExportJob | null }
      if (!data.job) return
      paintExportControls(data.job)
      if (data.job.status === 'done') {
        window.clearInterval(exportPollTimer)
        exportPollTimer = 0
        showToast(`MP4 ready: ${data.job.filename ?? 'director-cut.mp4'}`)
      } else if (data.job.status === 'error' || data.job.status === 'cancelled') {
        window.clearInterval(exportPollTimer)
        exportPollTimer = 0
        showToast(data.job.error ?? 'Export stopped')
      }
    } catch {
      /* ignore transient poll error */
    }
  }
  exportBtn.onclick = async () => {
    if (activeExportJob && (activeExportJob.status === 'queued' || activeExportJob.status === 'rendering' || activeExportJob.status === 'encoding')) {
      try {
        const res = await fetch('/api/reel/export/cancel', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: activeExportJob.id }),
        })
        const data = (await res.json()) as { ok: boolean; job?: ReelExportJob }
        if (exportPollTimer) {
          window.clearInterval(exportPollTimer)
          exportPollTimer = 0
        }
        paintExportControls(data.job ?? null)
        showToast('Export cancelled')
      } catch {
        /* ignore */
      }
      return
    }
    if (!lastPayload) return
    const [preset, quality] = exportProfSel.value.split('-') as [string, string]
    showToast(`Starting ${exportDevice.toUpperCase()} MP4 export (${preset} ${quality})…`)
    try {
      const res = await fetch('/api/reel/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          scene: lastPayload.scene,
          reel: lastPayload.activeReel,
          preset,
          quality,
          renderDevice: exportDevice,
          camera: 'director',
        }),
      })
      const data = (await res.json()) as { ok: boolean; job?: ReelExportJob; error?: string }
      if (data.job) {
        paintExportControls(data.job)
        if (exportPollTimer) window.clearInterval(exportPollTimer)
        exportPollTimer = window.setInterval(() => void pollExportJob(data.job!.id), 1000)
      }
      if (!data.ok) showToast(data.error ?? 'Export failed')
    } catch {
      showToast('Export request failed')
    }
  }
  fsBtn.onclick = () => {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.()
    else void document.exitFullscreen?.()
  }

  paintKind()
  paintFollow()
  paintMode('free')

  const pollSnapshotRelay = async () => {
    if (snapBusy || !lastPayload?.hasGlb) return
    try {
      const res = await fetch('/api/reel/snapshot/pending', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as {
        pending?: { id: string; scene: string; reel: string; updatedAt?: string; rev?: number; plan: any } | null
      }
      if (!data.pending || data.pending.scene !== lastPayload.scene) return
      if (data.pending.updatedAt && lastPayload.reel?.updatedAt !== data.pending.updatedAt) {
        void poll()
      }
      snapBusy = true
      const images = stage.renderSnapshotPlan(data.pending.plan)
      if (images.length > 0) {
        await fetch('/api/reel/snapshot/submit', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: data.pending.id, images }),
        })
      }
    } catch {
      /* non-fatal: Blender fallback covers */
    } finally {
      snapBusy = false
    }
  }

  const poll = async () => {
    const seq = ++pollSeq
    try {
      const q = new URLSearchParams({ client: 'live' })
      if (!followAgent && pinnedScene) q.set('scene', pinnedScene)
      if (!followAgent && pinnedReel) q.set('reel', pinnedReel)
      const [reelRes, scenesRes, sprueRes, wrightRes] = await Promise.all([
        fetch(`/api/reel/state?${q.toString()}`, { cache: 'no-store' }),
        fetch('/api/sprue/scenes', { cache: 'no-store' }).catch(() => null),
        fetch('/api/sprue/state', { cache: 'no-store' }).catch(() => null),
        fetch('/api/wright/state', { cache: 'no-store' }).catch(() => null),
      ])
      if (!reelRes.ok || seq !== pollSeq) return
      const payload = (await reelRes.json()) as ReelStatePayload
      if (!payload.ok || seq !== pollSeq) return
      lastPayload = payload
      paintSafeFrame()

      // Populate scene dropdown
      if (scenesRes && scenesRes.ok) {
        const scJson = (await scenesRes.json()) as { scenes?: Array<{ id: string; rev: number }> }
        const scList = scJson.scenes ?? [{ id: payload.scene, rev: 0 }]
        const scKey = scList.map((x) => `${x.id}:${x.rev}`).join('|')
        if (scKey !== loadedScenesKey) {
          sceneSel.innerHTML = scList.map((x) => `<option value="${x.id}">${x.id} (r${x.rev})</option>`).join('')
          loadedScenesKey = scKey
        }
      } else if (!loadedScenesKey) {
        sceneSel.innerHTML = `<option value="${payload.scene}">${payload.scene}</option>`
      }
      sceneSel.value = payload.scene
      document.title = `${viewKind === 'sprue' ? 'Sprue' : 'The Reel'} — ${payload.scene}${viewKind === 'reel' ? ` (${payload.reel.name})` : ''}`

      // Escalating compression advisory bar (shown only when scene exceeds threshold & not muted)
      if (sprueRes && sprueRes.ok) {
        const sp = (await sprueRes.json()) as {
          partCount?: number
          compressMuted?: boolean
          compressionAdvisory?: { tier?: string; meshCount?: number; muted?: boolean }
        }
        const adv = sp.compressionAdvisory
        if (adv && adv.tier && adv.tier !== 'none' && !adv.muted) {
          compBar.style.display = 'flex'
          compText.textContent = `⚠ ${adv.meshCount ?? sp.partCount} meshes (${adv.tier}) — viewport may slow`
        } else {
          compBar.style.display = 'none'
        }
      }

      // Production Horizon strip (follows last active chat automatically)
      if (wrightRes && wrightRes.ok) {
        const wr = (await wrightRes.json()) as {
          ok?: boolean
          activeSessionId?: string | null
          horizon?: {
            phase?: string
            linkedScene?: string | null
            inFlight?: { summary: string; gate: string } | null
            next?: Array<{ summary: string; gate: string }>
            awaitingHuman?: { summary: string } | null
            blocked?: { reason: string } | null
          } | null
          sceneResume?: { sceneId: string; pendingCount: number; awaitingHuman: boolean } | null
        }
        lastWrightSessionId = wr.activeSessionId ?? null
        lastWrightResumeScene = wr.sceneResume?.sceneId ?? null
        if (wr.ok && wr.horizon) {
          const h = wr.horizon
          const phasePrefix = h.phase ? `${h.phase} · ` : ''
          const mismatch = h.linkedScene && h.linkedScene !== payload.scene ? ` (horizon: ${h.linkedScene})` : ''
          horizonBar.style.display = 'flex'
          horizonResumeBtn.style.display = 'none'
          if (h.awaitingHuman) {
            horizonBar.style.background = 'rgba(212,161,76,0.16)'
            horizonText.textContent = `${phasePrefix}⏸ Dailies Gate: ${h.awaitingHuman.summary}${mismatch}`
            horizonApproveBtn.style.display = 'inline-block'
          } else if (h.blocked) {
            horizonBar.style.background = 'rgba(220,80,80,0.16)'
            horizonText.textContent = `${phasePrefix}⛔ Blocked: ${h.blocked.reason}${mismatch}`
            horizonApproveBtn.style.display = 'none'
          } else if (h.inFlight) {
            horizonBar.style.background = '#191c22'
            const nextN = h.next?.length ? ` · Next ${h.next.length}` : ''
            horizonText.textContent = `${phasePrefix}▶ [${h.inFlight.gate}] ${h.inFlight.summary}${nextN}${mismatch}`
            horizonApproveBtn.style.display = 'none'
          } else {
            horizonBar.style.background = '#191c22'
            horizonText.textContent = `${phasePrefix}Horizon · ${h.next?.length ?? 0} queued${mismatch}`
            horizonApproveBtn.style.display = 'none'
          }
        } else if (wr.ok && wr.sceneResume) {
          horizonBar.style.display = 'flex'
          horizonBar.style.background = '#191c22'
          horizonText.textContent = `Resume "${wr.sceneResume.sceneId}" horizon (${wr.sceneResume.pendingCount} beat${wr.sceneResume.pendingCount === 1 ? '' : 's'})`
          horizonApproveBtn.style.display = 'none'
          horizonResumeBtn.style.display = 'inline-block'
        } else {
          horizonBar.style.display = 'none'
        }
      }

      // Live agent activity indicator
      if (payload.lastActivity) {
        const ageS = Math.max(0, Math.round((Date.now() - payload.lastActivity.at) / 1000))
        const ageStr = ageS < 60 ? `${ageS}s ago` : `${Math.round(ageS / 60)}m ago`
        activityEl.textContent = `${payload.lastActivity.kind}: ${payload.lastActivity.reel} (${payload.lastActivity.summary} · ${ageStr})`
      } else if (payload.cast) {
        activityEl.textContent = `${payload.cast.actors.length} actors · ${payload.cast.totalMeshCount} meshes`
      }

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
          if (viewKind === 'sprue') {
            stage.setPlaying(false)
            stage.seek(0)
          }
        }
      }

      if (seq !== pollSeq) return

      const r = payload.reel
      const effBg = payload.effectiveBackground ?? resolveBackgroundSpec(r.background, payload.sceneBackground)
      const bgImgUrl =
        effBg.mode === 'hdri' && effBg.hdriPath
          ? `/api/reel/background/image?scene=${encodeURIComponent(payload.scene)}&reel=${encodeURIComponent(r.name)}&v=${encodeURIComponent(effBg.hdriPath)}`
          : undefined
      const bgKey = JSON.stringify(effBg)
      stage.setBackground(effBg, { imageUrl: bgImgUrl })
      paintBgControls(effBg)
      const clipsKey = payload.actionClips ? Object.keys(payload.actionClips).sort().join(',') : ''
      const reelKey = `${payload.scene}:${r.name}:${r.updatedAt}:${r.durationS}:${r.loop}:${r.cues.length}:${r.shots.length}:${r.stepFps ?? ''}:${r.bpm ?? ''}:${r.jitterMm ?? ''}:${r.jitterDeg ?? ''}:${bgKey}:${clipsKey}`
      if (reelKey !== loadedReelKey) {
        durationS = r.durationS
        scrubEl.max = String(durationS)
        stage.setReel(r, payload.sceneBackground, { backgroundImageUrl: bgImgUrl, actionClips: payload.actionClips })
        if (viewKind === 'sprue') {
          stage.setPlaying(false)
          stage.seek(0)
        }
        const stepKey = `${r.name}:${r.stepFps ?? ''}`
        if (stepKey !== loadedStepKey) {
          loadedStepKey = stepKey
          const specFps = typeof r.stepFps === 'number' && r.stepFps > 0 ? r.stepFps : null
          const hit = tickModes.findIndex((m) => m.fps === specFps)
          tickIdx = hit >= 0 ? hit : 0
          paintTick(specFps)
        }
        loadedReelKey = reelKey
        renderShotRail()
        renderDrawer()
      }
    } catch {
      /* retry on next tick */
    }
  }

  const hydrateActiveExport = async () => {
    if (exportPollTimer) return
    try {
      const res = await fetch('/api/reel/export/status', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { ok: boolean; job: ReelExportJob | null }
      const j = data.job
      if (j && (j.status === 'queued' || j.status === 'rendering' || j.status === 'encoding')) {
        paintExportControls(j)
        if (!exportPollTimer) {
          exportPollTimer = window.setInterval(() => void pollExportJob(j.id), 1000)
        }
      }
    } catch {
      /* ignore transient poll error */
    }
  }

  void poll()
  void hydrateActiveExport()
  window.setInterval(() => void poll(), 1800)
  window.setInterval(() => void pollSnapshotRelay(), 500)
  window.setInterval(() => void hydrateActiveExport(), 5000)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountStandalonePlayer)
} else {
  mountStandalonePlayer()
}
