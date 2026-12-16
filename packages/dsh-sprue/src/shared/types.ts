/** Shared constants & DTO types — pure data, importable from host, client, and core. */

export const PLUGIN_NAME = 'dsh-sprue'
export const PLUGIN_VERSION = '0.1.1'

/** Dust/Sand3D generation header — exact key order, no spaces, per the Dust model card. */
export interface DustHeaderOptions {
  /** "generate" (default) — Sand3D program synthesis. */
  task?: 'generate'
  lang?: 'sand3d'
  /** Sand3D library version constraint; the model card shows "1.x.x". */
  version?: string
  /** "parts" (named def parts) or "flat" (CAD feature-tree solid). */
  form?: 'parts' | 'flat'
  joints?: boolean
  /** Optional bounding box in mm (mutually exclusive with largestDimension). */
  bbox?: { min: [number, number, number]; max: [number, number, number] }
  /** Optional largest-dimension constraint in mm (mutually exclusive with bbox). */
  largestDimension?: number
}

/** Structured build receipt returned by tools/routes after every compile. */
export interface BuildReceipt {
  ok: boolean
  error?: string
  /** Failure stage: guard | parse | exec | build | export | glb | timeout | spawn | draft | store | patch | upload */
  stage?: string
  /** Program revision after this build. */
  rev?: number
  /** Named parts (GLB node names) with world bbox in mm, z-up. */
  parts?: { name: string; bboxMm: { min: [number, number, number]; max: [number, number, number] } }[]
  totalBboxMm?: { min: [number, number, number]; max: [number, number, number] }
  /** Wall-clock ms of the sidecar build. */
  buildMs?: number
}

/** Geometric reference extracted by the client raycaster on click. */
export interface PartReference {
  partName: string
  pointMm: [number, number, number]
  faceNormal: [number, number, number]
}