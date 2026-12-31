/**
 * Node-only Cast Sheet builder & canonical SHA-256 rig fingerprint.
 * Kept separate from `cast.ts` so browser bundles (`stage.ts` -> `parseGlbHierarchy`)
 * never pull `node:crypto` into the browser module graph.
 */
import { createHash } from 'node:crypto'
import {
  round1,
  type CastActor,
  type CastJoint,
  type CastSheet,
  type Vec3,
} from '../shared/types.ts'
import type { ParsedActorNode, ParsedGlbHierarchy } from './cast.ts'

const MAX_CAST_ACTORS = 40

function toCastActor(node: ParsedActorNode, hierarchy: ParsedGlbHierarchy): CastActor {
  const actorFp = node.joints.length > 0 ? computeActorRigFingerprint(hierarchy, node) : null
  return {
    name: node.path,
    nodeName: node.nodeName,
    meshCount: node.meshCount,
    childCount: node.children.length,
    bboxMm: node.bboxMm,
    centerMm: node.centerMm,
    sizeMm: node.sizeMm,
    originMm: node.originMm,
    joints: node.joints,
    ...(actorFp ? { rigFingerprint: actorFp } : {}),
  }
}

/**
 * Strip duplicate suffixes appended by Plinth composition (`_2`, `_3`) or Blender/glTF (`.001`, `.002`)
 * so per-actor rig fingerprints match across multi-actor sets (e.g. Arcade vs George `_2`).
 */
export function stripDuplicateSuffix(name: string): string {
  return name.trim().replace(/(?:\.\d{3}|_\d+)$/, '')
}

function normalizePathForFingerprint(path: string | null | undefined, actorRootPath?: string): string | null {
  if (!path || !path.trim()) return null
  let p = path.trim()
  if (actorRootPath) {
    if (p === actorRootPath) return null
    if (p.startsWith(`${actorRootPath}/`)) {
      p = p.slice(actorRootPath.length + 1)
    }
  }
  const segs = p.split('/').map((s) => stripDuplicateSuffix(s))
  return segs.join('/') || null
}

/**
 * Canonical SHA-256 rig fingerprint over sorted joint topology + quantized axes + limits.
 * Mirrors `dsh-kitbox`'s `computeRigFingerprint()` bit-for-bit so sealed motion clips bind cleanly.
 */
export function computeJointsRigFingerprint(joints: CastJoint[]): string | null {
  if (!joints || joints.length === 0) return null
  const quantAxis = (v?: Vec3 | null): Vec3 | null => {
    if (!v || v.length !== 3) return null
    const len = Math.hypot(v[0], v[1], v[2])
    if (!Number.isFinite(len) || len < 1e-6) return null
    return [
      Math.round((v[0] / len) * 100) / 100,
      Math.round((v[1] / len) * 100) / 100,
      Math.round((v[2] / len) * 100) / 100,
    ]
  }
  const canonical = [...joints]
    .filter((j) => typeof j.name === 'string' && j.name.trim().length > 0)
    .map((j) => ({
      name: j.name.trim(),
      parent: j.parentPath ? j.parentPath.trim() : null,
      axis: quantAxis(j.axisVec),
      range:
        j.range && j.range.length === 2 && Number.isFinite(j.range[0]) && Number.isFinite(j.range[1])
          ? [round1(j.range[0]), round1(j.range[1])]
          : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex')
}

/**
 * Normalized SHA-256 rig fingerprint for a single actor subtree: strips actor root prefix
 * and duplicate `_2` / `.001` suffixes so duplicate dolls in multi-actor sets share one fingerprint.
 */
export function computeNormalizedJointsRigFingerprint(
  joints: CastJoint[],
  actorRootPath?: string,
): string | null {
  if (!joints || joints.length === 0) return null
  const quantAxis = (v?: Vec3 | null): Vec3 | null => {
    if (!v || v.length !== 3) return null
    const len = Math.hypot(v[0], v[1], v[2])
    if (!Number.isFinite(len) || len < 1e-6) return null
    return [
      Math.round((v[0] / len) * 100) / 100,
      Math.round((v[1] / len) * 100) / 100,
      Math.round((v[2] / len) * 100) / 100,
    ]
  }
  const canonical = [...joints]
    .filter((j) => typeof j.name === 'string' && j.name.trim().length > 0)
    .map((j) => ({
      name: stripDuplicateSuffix(j.name),
      parent: normalizePathForFingerprint(j.parentPath, actorRootPath),
      axis: quantAxis(j.axisVec),
      range:
        j.range && j.range.length === 2 && Number.isFinite(j.range[0]) && Number.isFinite(j.range[1])
          ? [round1(j.range[0]), round1(j.range[1])]
          : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex')
}

/** Filter `hierarchy.joints` strictly to an actor's subtree and compute its normalized rigFingerprint. */
export function getActorSubtreeJoints(
  hierarchy: ParsedGlbHierarchy,
  actorNode: ParsedActorNode,
): CastJoint[] {
  const prefix = `${actorNode.path}/`
  return hierarchy.joints.filter(
    (j) => j.nodePath === actorNode.path || (typeof j.nodePath === 'string' && j.nodePath.startsWith(prefix)),
  )
}

export function computeActorRigFingerprint(
  hierarchy: ParsedGlbHierarchy,
  actorNode: ParsedActorNode,
): string | null {
  const sub = getActorSubtreeJoints(hierarchy, actorNode)
  if (sub.length === 0) return null
  return computeNormalizedJointsRigFingerprint(sub, actorNode.path)
}

/**
 * Build a compact Director's Cast Sheet (<600 tokens) from a parsed GLB hierarchy.
 * Pass `expand` to inspect the direct sub-dolls of one hero actor.
 */
export function buildCastSheet(
  scene: string,
  hierarchy: ParsedGlbHierarchy,
  expand?: string,
): CastSheet {
  let list: ParsedActorNode[]
  let expanded: string | undefined

  if (expand && expand.trim()) {
    const needle = expand.trim()
    const target = hierarchy.byName.get(needle)
    if (!target) {
      throw new Error(`reel_cast: actor ${JSON.stringify(needle)} not found in scene ${JSON.stringify(scene)}`)
    }
    expanded = target.path
    list = target.children.length > 0 ? target.children : [target]
  } else {
    list = hierarchy.topActors
  }

  // Keep cast sheet compact: cap at MAX_CAST_ACTORS sorted by bounding volume desc
  const volume = (a: ParsedActorNode) =>
    Math.max(1, a.sizeMm[0]) * Math.max(1, a.sizeMm[1]) * Math.max(1, a.sizeMm[2])
  const capped =
    list.length <= MAX_CAST_ACTORS
      ? list
      : [...list].sort((a, b) => volume(b) - volume(a)).slice(0, MAX_CAST_ACTORS)

  const jointTree = hierarchy.joints.map((j) => {
    const parent = j.parent ?? j.parentPath ?? '(root)'
    const segStr = typeof j.segmentLenMm === 'number' ? ` len=${j.segmentLenMm}mm` : ''
    const pos = `[${j.positionMm.map((v) => round1(v)).join(', ')}]`
    const axStr = j.axisLabel ?? (Array.isArray(j.axis) ? `[${j.axis.join(', ')}]` : String(j.axis ?? '+Z'))
    const vecStr = j.axisVec ? ` [${j.axisVec.join(', ')}]` : ''
    const tiltStr = j.frameTiltDeg ? ` frameTilt=${j.frameTiltDeg}°` : ''
    const rangeStr = j.range ? ` range=[${j.range[0]}°, ${j.range[1]}°]` : ` ${j.kind ?? 'continuous'}`
    return `${j.name} (parent: ${parent}${segStr}) @ ${pos}mm · axis=${axStr}${vecStr}${tiltStr} ·${rangeStr}`
  })

  const rigFingerprint = computeJointsRigFingerprint(hierarchy.joints)

  return {
    scene,
    totalBboxMm: hierarchy.totalBboxMm,
    totalMeshCount: hierarchy.totalMeshCount,
    ...(expanded ? { expanded } : {}),
    actors: capped.map((a) => toCastActor(a, hierarchy)),
    lights: hierarchy.lights,
    joints: hierarchy.joints,
    ...(jointTree.length > 0 ? { jointTree } : {}),
    ...(rigFingerprint ? { rigFingerprint } : {}),
    ...(hierarchy.anchors.length > 0 ? { anchors: hierarchy.anchors } : {}),
  }
}
