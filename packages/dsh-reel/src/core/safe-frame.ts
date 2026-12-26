/**
 * Deterministic 9:16 center-third safe-frame guide geometry (P1: Dual-Delivery framing).
 *
 * Both Three.js PerspectiveCamera and Blender (`sensor_fit = "VERTICAL"`) lock vertical FOV
 * to the camera focal length (`lensMm`). Therefore, inside any viewport or 16:9 render tile
 * of size (width, height), the exact 9:16 Short vertical crop occupies:
 *   cropW = min(width, height * (9 / 16))
 *   cropH = cropW * (16 / 9)
 * In a standard 16:9 frame (e.g. 1280×720), cropW / width = (9/16) / (16/9) = 81/256 ≈ 31.64%
 * (left edge 34.18%, right edge 65.82% — the center-third dual-delivery safe column).
 */
import { nz, type ReelSafeFrameMode } from '../shared/types.ts'

export const ASPECT_16_9 = 16 / 9
export const ASPECT_9_16 = 9 / 16
/** Exact 9:16 crop width fraction inside a 16:9 frame: (9/16) / (16/9) = 81/256 ≈ 0.31640625. */
export const SAFE_9_16_IN_16_9_RATIO = ASPECT_9_16 / ASPECT_16_9

export interface SafeFrameRect {
  mode: '9:16'
  viewportWidth: number
  viewportHeight: number
  /** Exact 9:16 crop rectangle in viewport pixel coordinates. */
  cropX: number
  cropY: number
  cropW: number
  cropH: number
  /** Horizontal crop boundaries as percentages of viewport width (0..100). */
  leftPct: number
  rightPct: number
  widthPct: number
  /** Shorts/Reels UI safe vertical margins inside the 9:16 crop (10% top header, 20% bottom caption/UI). */
  topSafeY: number
  bottomSafeY: number
  /** Inner action-safe inset inside the 9:16 crop (5% horizontal margin on each side). */
  actionSafeX: number
  actionSafeW: number
  /** Optional 16:9 outer guide bounds when viewport is wider than 16:9. */
  frame16x9: { x: number; y: number; w: number; h: number } | null
}

export function normalizeSafeFrameMode(raw: unknown): ReelSafeFrameMode | undefined {
  if (raw === true || raw === '9:16' || raw === '9x16' || raw === 'dual' || raw === 'shorts') {
    return '9:16'
  }
  if (raw === false || raw === 'off' || raw === 'none') {
    return 'off'
  }
  return undefined
}

/**
 * Compute pixel-accurate 9:16 vertical crop guide coordinates for a given canvas/tile size.
 */
export function computeSafeFrameGuide(width: number, height: number): SafeFrameRect {
  const w = Math.max(1, Number.isFinite(width) ? width : 1)
  const h = Math.max(1, Number.isFinite(height) ? height : 1)
  const aspect = w / h

  let cropW: number
  let cropH: number
  if (aspect >= ASPECT_9_16) {
    cropH = h
    cropW = h * ASPECT_9_16
  } else {
    cropW = w
    cropH = w / ASPECT_9_16
  }

  const cropX = (w - cropW) * 0.5
  const cropY = (h - cropH) * 0.5
  const leftPct = nz((cropX / w) * 100)
  const widthPct = nz((cropW / w) * 100)
  const rightPct = nz(((cropX + cropW) / w) * 100)

  const topSafeY = nz(cropY + cropH * 0.1)
  const bottomSafeY = nz(cropY + cropH * 0.8)
  const actionInset = cropW * 0.05
  const actionSafeX = nz(cropX + actionInset)
  const actionSafeW = nz(cropW - actionInset * 2)

  let frame16x9: SafeFrameRect['frame16x9'] = null
  if (aspect > ASPECT_16_9 + 0.02) {
    const fw = h * ASPECT_16_9
    frame16x9 = { x: nz((w - fw) * 0.5), y: 0, w: nz(fw), h: nz(h) }
  }

  return {
    mode: '9:16',
    viewportWidth: nz(w),
    viewportHeight: nz(h),
    cropX: nz(cropX),
    cropY: nz(cropY),
    cropW: nz(cropW),
    cropH: nz(cropH),
    leftPct,
    rightPct,
    widthPct,
    topSafeY,
    bottomSafeY,
    actionSafeX,
    actionSafeW,
    frame16x9,
  }
}

/**
 * Compute clean even 16:9 tile dimensions for `reel_preview` when safeFrame === '9:16'.
 * Keeps the 2x2 contact sheet crisp and compact while showing the full 16:9 frame + 9:16 center-third.
 */
export function computeSafeFramePreviewTileDims(size: number): { width: number; height: number } {
  const clamped = Math.max(256, Math.min(1024, Math.trunc(Number.isFinite(size) ? size : 448)))
  const rawW = Math.min(768, Math.max(384, Math.round((clamped * 16) / 9 / 2) * 2))
  const height = Math.max(216, Math.round((rawW * 9) / 16 / 2) * 2)
  const width = Math.round((height * 16) / 9 / 2) * 2
  return { width, height }
}
