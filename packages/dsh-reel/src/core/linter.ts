/**
 * Deterministic ~10 ms Continuity, Articulated-FK & Physics Linter (`reel_check`).
 *
 * Samples the reel at 10 Hz in pure Node math (zero rendering) and returns
 * concise, 1-line actionable fixes for:
 * - missing targets (actors, lights, joints, pose_frame keys, couple partners, handLinks)
 * - timing windows out of bounds
 * - ground clamp / foot-below-ground drops (using FK-propagated subtree bboxes)
 * - foot-contact float advisories on articulated characters during knee bends / dips
 * - hand-link drift on coupled partner dances (`handLink`)
 * - inter-character & body-vs-static FK-propagated collisions (skipping intra-character
 *   sibling joints, deliberate `attach`, and `couple_orbit` contact pairs)
 * - camera-vs-subject sightline occlusions
 * - extreme framing (<14% or >96% vertical screen coverage)
 */
import {
  round1,
  type ActionClipData,
  type BboxMm,
  type DeadCueEntry,
  type ForwardAxis,
  type IkResidualEntry,
  type LintFinding,
  type MotionProbeNodeReport,
  type MotionProbePairwiseReport,
  type MotionProbeReport,
  type MotionProbeSample,
  type ReelCheckReport,
  type ReelDofMetrics,
  type ReelShotTelemetry,
  type ReelSpec,
  type Vec3,
} from '../shared/types.ts'
import type { ParsedActorNode, ParsedGlbHierarchy } from './cast.ts'
import {
  computeActorRigFingerprint,
  computeJointsRigFingerprint,
  computeNormalizedJointsRigFingerprint,
  getActorSubtreeJoints,
} from './cast-sheet.ts'
import { evaluateCameraAt, resolveShotWindow } from './camera.ts'
import { discoverArmChain, discoverLegChain, HAND_PRESET_NAMES, isHandPresetName } from './ik.ts'
import {
  beatToSeconds,
  evaluateReelAt,
  isFootNodeName,
  normalizeMaterialStyle,
  resolveCueWindow,
  resolvePoseTarget,
  resolveScopedJoint,
  resolveStrictScopedJoint,
  resolveSwapVariant,
  type ActorPose,
} from './kinematics.ts'

function aabbOverlap(a: BboxMm, b: BboxMm, eps = 1): boolean {
  return (
    a.max[0] > b.min[0] + eps && a.min[0] < b.max[0] - eps &&
    a.max[1] > b.min[1] + eps && a.min[1] < b.max[1] - eps &&
    a.max[2] > b.min[2] + eps && a.min[2] < b.max[2] - eps
  )
}

/** Surface-to-surface Euclidean gap between two AABBs (0 when touching/overlapping). */
function aabbDistance(a: BboxMm, b: BboxMm): number {
  const dx = Math.max(0, a.min[0] - b.max[0], b.min[0] - a.max[0])
  const dy = Math.max(0, a.min[1] - b.max[1], b.min[1] - a.max[1])
  const dz = Math.max(0, a.min[2] - b.max[2], b.min[2] - a.max[2])
  return Math.hypot(dx, dy, dz)
}

/**
 * Segment-AABB intersection test (slab method) for ray from `p0` to `p1`.
 * Returns true if the segment strictly pierces the box (t in [0.02, 0.95]).
 */
function segmentIntersectsBox(p0: Vec3, p1: Vec3, box: BboxMm): boolean {
  let tMin = 0.02
  let tMax = 0.95
  for (let i = 0; i < 3; i++) {
    const dir = p1[i]! - p0[i]!
    const minB = box.min[i]!
    const maxB = box.max[i]!
    if (Math.abs(dir) < 1e-6) {
      if (p0[i]! < minB || p0[i]! > maxB) return false
    } else {
      let t1 = (minB - p0[i]!) / dir
      let t2 = (maxB - p0[i]!) / dir
      if (t1 > t2) {
        const tmp = t1
        t1 = t2
        t2 = tmp
      }
      tMin = Math.max(tMin, t1)
      tMax = Math.min(tMax, t2)
      if (tMin > tMax) return false
    }
  }
  return tMax >= tMin
}

function closestName(needle: string, candidates: string[]): string | null {
  if (candidates.length === 0) return null
  const low = needle.toLowerCase()
  const sub = candidates.find((c) => c.toLowerCase().includes(low) || low.includes(c.toLowerCase()))
  return sub ?? candidates[0]!
}

export interface LintReelOptions {
  /** Pre-resolved sealed `wk.action.v1` motion clips keyed by slug. */
  actionClips?: Record<string, ActionClipData>
  /** Canonical SHA-256 rig fingerprint of the current scene's joint hierarchy. */
  rigFingerprint?: string | null
  probeTimes?: number[]
  probeNodes?: string[]
}

export function lintReel(
  scene: string,
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  sampleHz = 10,
  opts?: LintReelOptions,
): ReelCheckReport {
  const tStart = performance.now()
  const hz = Math.max(2, Math.min(20, Math.round(sampleHz)))
  const durationS = Math.max(0.1, spec.durationS)
  const samples = Math.min(600, Math.max(2, Math.ceil(durationS * hz) + 1))
  const findings: LintFinding[] = []

  const actorNames = [...hierarchy.byName.keys()]
  const jointNames = hierarchy.joints.map((j) => j.name)
  const lightNames = hierarchy.lights.map((l) => l.name)
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0

  // 1. Static target & timing checks
  const hasBpm = typeof spec.bpm === 'number' && Number.isFinite(spec.bpm) && spec.bpm > 0
  for (const cue of spec.cues) {
    if (cue.muted) continue
    const [winStart] = resolveCueWindow(cue, spec)
    const startT = round1(winStart)

    const cueTarget = cue.target ?? ''

    if (cue.verb === 'light_cue') {
      if (!lightNames.includes(cueTarget)) {
        const hint = closestName(cueTarget, lightNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `light_cue "${cue.id}" targets unknown light "${cueTarget}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast() to list lights` : 'call reel_cast() — scene has no punctual lights',
        })
      }
    } else if (cue.verb === 'action') {
      const actorName = cueTarget || cue.actor || ''
      const actorNode = actorName ? (hierarchy.byName.get(actorName) ?? null) : null
      if (!actorNode) {
        const hint = closestName(actorName, actorNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `action cue "${cue.id}" targets unknown actor "${actorName}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid actors',
        })
      }
      const clipSlug = typeof cue.clip === 'string' ? cue.clip.trim() : ''
      if (!clipSlug) {
        findings.push({
          severity: 'error',
          kind: 'action_seal',
          id: cue.id,
          tS: startT,
          message: `action cue "${cue.id}" is missing required "clip" slug`,
          fix: 'set clip: "<kitbox_action_slug>" (call kitbox_query(kind="actions") to see sealed clips)',
        })
      } else {
        const pinKey = clipSlug && typeof cue.clipSha256 === 'string' && cue.clipSha256.trim() ? `${clipSlug}@${cue.clipSha256.trim()}` : ''
        const clip =
          opts?.actionClips?.[`__cue__:${cue.id}`] ??
          (pinKey ? opts?.actionClips?.[pinKey] : undefined) ??
          opts?.actionClips?.[clipSlug]
        if (!clip) {
          findings.push({
            severity: 'error',
            kind: 'action_seal',
            id: cue.id,
            tS: startT,
            message: `action cue "${cue.id}" references sealed clip "${clipSlug}" which is not in Kitbox vault.db`,
            fix: `import "${clipSlug}" via kitbox_import_action() or check kitbox_query(kind="actions")`,
          })
        } else {
          if (cue.clipSha256 && clip.clipSha256 !== cue.clipSha256.trim().toLowerCase()) {
            findings.push({
              severity: 'error',
              kind: 'action_seal',
              id: cue.id,
              tS: startT,
              message: `action cue "${cue.id}" pinned clipSha256 ${cue.clipSha256.slice(0, 12)}… does not match vault clip "${clipSlug}" (${clip.clipSha256.slice(0, 12)}…)`,
              fix: `update clipSha256 to "${clip.clipSha256}" or import the expected immutable clip version`,
            })
          }
          // Strict actor-scoped joint channel binding check (identical to runtime kinematics)
          let allChannelsBound = true
          const boundJoints: typeof hierarchy.joints = []
          const channelKeys = clip.channels ? Object.keys(clip.channels) : []
          if (actorNode && channelKeys.length > 0) {
            for (const chName of channelKeys) {
              const mapped = cue.jointMap?.[chName] ?? chName
              const bound = resolveStrictScopedJoint(hierarchy, actorNode, mapped)
              if (!bound.ok) {
                allChannelsBound = false
                const hint = closestName(mapped, actorNode.joints.length > 0 ? actorNode.joints : jointNames)
                findings.push({
                  severity: 'error',
                  kind: 'action_rig',
                  id: cue.id,
                  tS: startT,
                  message:
                    bound.reason === 'ambiguous'
                      ? `action cue "${cue.id}" channel "${chName}" (mapped "${mapped}") is ambiguous on "${actorName}" (matches: ${(bound.matches ?? []).join(', ')})`
                      : `action cue "${cue.id}" channel "${chName}" (mapped "${mapped}") does not bind to any joint on "${actorName}"`,
                  fix:
                    bound.reason === 'ambiguous'
                      ? `disambiguate "${chName}" in cue.jointMap using a full joint name on "${actorName}"`
                      : hint
                        ? `map "${chName}" -> "${hint}" in cue.jointMap or call reel_cast()`
                        : `ensure "${actorName}" has matching joints or set cue.jointMap`,
                })
              } else {
                boundJoints.push(bound.jointMeta)
              }
            }
          }
          // Per-actor subtree rigFingerprint + subset channel compatibility:
          // Match exact subtree fp, normalized subtree fp (handles _2/.001 duplicates), or bound-subset fp
          // (handles superset rigs like doll_v2), while still flagging genuinely mismatched fingerprints.
          if (clip.rigFingerprint && actorNode) {
            const subJoints = getActorSubtreeJoints(hierarchy, actorNode)
            const actorExactFp = computeJointsRigFingerprint(subJoints)
            const actorNormFp = computeActorRigFingerprint(hierarchy, actorNode)
            const subsetExactFp = boundJoints.length > 0 ? computeJointsRigFingerprint(boundJoints) : null
            const subsetNormFp =
              boundJoints.length > 0 ? computeNormalizedJointsRigFingerprint(boundJoints, actorNode.path) : null
            const fpMatches =
              clip.rigFingerprint === actorExactFp ||
              clip.rigFingerprint === actorNormFp ||
              clip.rigFingerprint === subsetExactFp ||
              clip.rigFingerprint === subsetNormFp ||
              (opts?.rigFingerprint != null && clip.rigFingerprint === opts.rigFingerprint)
            if (!fpMatches) {
              findings.push({
                severity: 'warn',
                kind: 'action_rig',
                id: cue.id,
                tS: startT,
                message: `action cue "${cue.id}" clip "${clipSlug}" rigFingerprint (${clip.rigFingerprint.slice(0, 10)}…) differs from actor "${actorName}" rig (${(actorNormFp ?? actorExactFp ?? opts?.rigFingerprint ?? 'none').slice(0, 10)}…)`,
                fix: allChannelsBound
                  ? 'all clip channels bound cleanly — re-import clip against the current actor rig to clear fingerprint warning'
                  : 'verify jointMap bindings or re-import clip against the current rig fingerprint',
              })
            }
          }
        }
      }
    } else if (cue.verb === 'pose') {
      if (!resolvePoseTarget(hierarchy, cueTarget, cue.joint)) {
        const hint = closestName(cue.joint ?? cueTarget, [...jointNames, ...actorNames])
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `pose cue "${cue.id}" targets unknown joint/actor "${cue.joint ?? cueTarget}"`,
          fix: hint ? `replace target/joint with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid joints',
        })
      }
    } else if (cue.verb === 'pose_frame') {
      const actorName = cue.actor ?? cueTarget
      const actorNode = hierarchy.byName.get(actorName)
      if (!actorNode) {
        const hint = closestName(actorName, actorNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `pose_frame "${cue.id}" targets unknown actor "${actorName}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid actors',
        })
      } else {
        const checkHandPreset = (field: 'handL' | 'handR', val: unknown) => {
          if (val !== undefined && !isHandPresetName(val)) {
            findings.push({
              severity: 'error',
              kind: 'missing_target',
              id: cue.id,
              tS: startT,
              message: `pose_frame "${cue.id}" has unknown ${field} preset ${JSON.stringify(val)}`,
              fix: `use one of: ${HAND_PRESET_NAMES.join(', ')}`,
            })
          }
        }
        checkHandPreset('handL', cue.handL)
        checkHandPreset('handR', cue.handR)
        const checkedKeys = new Set<string>()
        const allJointMaps: Array<Record<string, number>> = []
        if (cue.joints) allJointMaps.push(cue.joints)
        if (Array.isArray(cue.frames)) {
          for (const fr of cue.frames) {
            checkHandPreset('handL', fr.handL)
            checkHandPreset('handR', fr.handR)
            if (fr.joints) allJointMaps.push(fr.joints)
          }
        }
        for (const jm of allJointMaps) {
          for (const k of Object.keys(jm)) {
            if (checkedKeys.has(k)) continue
            checkedKeys.add(k)
            if (!resolveScopedJoint(hierarchy, actorNode, k)) {
              const hint = closestName(k, actorNode.joints.length > 0 ? actorNode.joints : jointNames)
              findings.push({
                severity: 'error',
                kind: 'missing_target',
                id: cue.id,
                tS: startT,
                message: `pose_frame "${cue.id}" references unknown joint "${k}" on "${actorName}"`,
                fix: hint ? `replace "${k}" with "${hint}" or call reel_cast()` : 'call reel_cast() to inspect joint names',
              })
            }
          }
        }
      }
    } else if (cue.verb === 'hand_lock') {
      const fromName = typeof cue.from === 'string' && cue.from.trim() ? cue.from.trim() : cueTarget
      if (!fromName || (!hierarchy.byName.has(fromName) && !hierarchy.nodeByJointName.has(fromName))) {
        const hint = closestName(fromName, [...hierarchy.anchors.map((a) => a.name), ...actorNames])
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" references unknown source hand/grip "${fromName}"`,
          fix: hint ? `replace from with "${hint}" or call reel_cast()` : 'call reel_cast() to inspect grip/hand nodes',
        })
      } else if (!discoverArmChain(hierarchy, fromName)) {
        findings.push({
          severity: 'warn',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" could not discover a shoulder→elbow arm chain above "${fromName}"`,
          fix: 'point from at a grip/hand/wrist node under a shoulder+elbow joint hierarchy (or tag joints with role="arm_l.shoulder" / "arm_l.elbow")',
        })
      }
      if (cue.to === undefined) {
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" is missing target "to" (partner grip, body/prop node, or [x,y,z] mm)`,
          fix: 'set to to a partner grip node (e.g. "lyra_grip_r"), body/prop node, or [x, y, z] mm point',
        })
      } else if (typeof cue.to === 'string' && !hierarchy.byName.has(cue.to) && !hierarchy.nodeByJointName.has(cue.to)) {
        const hint = closestName(cue.to, [...hierarchy.anchors.map((a) => a.name), ...actorNames])
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" targets unknown node/anchor "${cue.to}"`,
          fix: hint ? `replace to with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid nodes/anchors',
        })
      }
      if (cue.handPose !== undefined && !isHandPresetName(cue.handPose)) {
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" has unknown handPose ${JSON.stringify(cue.handPose)}`,
          fix: `use one of: ${HAND_PRESET_NAMES.join(', ')}`,
        })
      }
      if (cue.partnerHandPose !== undefined && !isHandPresetName(cue.partnerHandPose)) {
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" has unknown partnerHandPose ${JSON.stringify(cue.partnerHandPose)}`,
          fix: `use one of: ${HAND_PRESET_NAMES.join(', ')}`,
        })
      }
    } else if (cue.verb === 'foot_lock') {
      const actorName = cueTarget || cue.actor || ''
      const actorNode = hierarchy.byName.get(actorName)
      if (!actorNode) {
        const hint = closestName(actorName, actorNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `foot_lock "${cue.id}" targets unknown actor "${actorName}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid actors',
        })
      } else {
        const stance = cue.stance === 'left' || cue.stance === 'right' ? cue.stance : 'both'
        const needL = stance === 'both' || stance === 'left'
        const needR = stance === 'both' || stance === 'right'
        if (needL && !discoverLegChain(hierarchy, actorNode, 'l')) {
          findings.push({
            severity: 'warn',
            kind: 'foot_contact',
            id: cue.id,
            tS: startT,
            message: `foot_lock "${cue.id}" could not discover left hip→knee leg chain on "${actorName}"`,
            fix: 'ensure hip_l/knee_l joints (or role="leg_l.hip"/"leg_l.knee") + sole_l/foot_l exist',
          })
        }
        if (needR && !discoverLegChain(hierarchy, actorNode, 'r')) {
          findings.push({
            severity: 'warn',
            kind: 'foot_contact',
            id: cue.id,
            tS: startT,
            message: `foot_lock "${cue.id}" could not discover right hip→knee leg chain on "${actorName}"`,
            fix: 'ensure hip_r/knee_r joints (or role="leg_r.hip"/"leg_r.knee") + sole_r/foot_r exist',
          })
        }
      }
    } else if (cue.verb === 'turn') {
      const actorName = cueTarget || cue.actor || ''
      if (!hierarchy.byName.has(actorName)) {
        const hint = closestName(actorName, actorNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `turn "${cue.id}" targets unknown actor "${actorName}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid actors',
        })
      }
    } else if (cue.verb === 'couple' || cue.verb === 'couple_orbit') {
      const leader = cue.actors?.[0] ?? cueTarget
      const follower = cue.actors?.[1] ?? cue.partner
      if (!leader || !hierarchy.byName.has(leader)) {
        const hint = closestName(leader ?? '', actorNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `${cue.verb} "${cue.id}" targets unknown leader "${leader ?? ''}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid actors',
        })
      }
      if (!follower || !hierarchy.byName.has(follower)) {
        const hint = closestName(follower ?? '', actorNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `${cue.verb} "${cue.id}" targets unknown partner "${follower ?? ''}"`,
          fix: hint ? `set partner to "${hint}" or call reel_cast()` : 'set partner to a valid actor from reel_cast()',
        })
      }
      if (cue.handLink) {
        for (const endName of [cue.handLink.from, cue.handLink.to]) {
          if (!hierarchy.byName.has(endName) && !hierarchy.nodeByJointName.has(endName)) {
            const hint = closestName(endName, [...hierarchy.anchors.map((a) => a.name), ...jointNames, ...actorNames])
            findings.push({
              severity: 'warn',
              kind: 'missing_target',
              id: cue.id,
              tS: startT,
              message: `${cue.verb} "${cue.id}" handLink references unknown node/joint "${endName}"`,
              fix: hint ? `use "${hint}" or call reel_cast(expand=...)` : 'call reel_cast(expand=...) to find hand node names',
            })
          }
        }
      }
    } else if (cue.verb === 'swap') {
      const parentActor =
        cueTarget && cueTarget !== '__scene__' ? (hierarchy.byName.get(cueTarget) ?? null) : null
      if (cueTarget && cueTarget !== '__scene__' && !parentActor) {
        const hint = closestName(cueTarget, actorNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `swap "${cue.id}" targets unknown actor "${cueTarget}"`,
          fix: hint ? `replace target with "${hint}" or "__scene__"` : 'use "__scene__" or call reel_cast()',
        })
      }
      for (const v of cue.variants ?? []) {
        if (!resolveSwapVariant(hierarchy, parentActor, v)) {
          const hint = closestName(v, actorNames)
          findings.push({
            severity: 'error',
            kind: 'missing_target',
            id: cue.id,
            tS: startT,
            message: `swap "${cue.id}" references unknown variant "${v}"`,
            fix: hint ? `replace variant "${v}" with "${hint}" or call reel_cast(expand=...)` : 'call reel_cast(expand=...) to list variant nodes',
          })
        }
      }
    } else if (cue.verb === 'hide') {
      const hideTargets: string[] = []
      if (cueTarget) hideTargets.push(cueTarget)
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === 'string' && tn.trim() && !hideTargets.includes(tn.trim())) {
            hideTargets.push(tn.trim())
          }
        }
      }
      if (hideTargets.length === 0) {
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `hide "${cue.id}" has no target or targets[]`,
          fix: 'set target: "<actor>" or targets: ["<actor1>", "<actor2>"]',
        })
      } else {
        for (const ht of hideTargets) {
          if (!hierarchy.byName.has(ht) && !hierarchy.nodeByJointName.has(ht)) {
            const hint = closestName(ht, actorNames)
            findings.push({
              severity: 'error',
              kind: 'missing_target',
              id: cue.id,
              tS: startT,
              message: `hide "${cue.id}" targets unknown actor/part "${ht}"`,
              fix: hint ? `replace "${ht}" with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid actor/part names',
            })
          }
        }
      }
    } else if (cue.verb === 'material' || cue.verb === 'wireframe') {
      const matTargets: string[] = []
      if (cueTarget) matTargets.push(cueTarget)
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === 'string' && tn.trim() && !matTargets.includes(tn.trim())) {
            matTargets.push(tn.trim())
          }
        }
      }
      if (matTargets.length === 0) {
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `${cue.verb} "${cue.id}" has no target or targets[]`,
          fix: 'set target: "<actor>" or targets: ["<actor1>", "<actor2>"]',
        })
      } else {
        for (const mt of matTargets) {
          if (!hierarchy.byName.has(mt) && !hierarchy.nodeByJointName.has(mt)) {
            const hint = closestName(mt, actorNames)
            findings.push({
              severity: 'error',
              kind: 'missing_target',
              id: cue.id,
              tS: startT,
              message: `${cue.verb} "${cue.id}" targets unknown actor/part "${mt}"`,
              fix: hint ? `replace "${mt}" with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid actor/part names',
            })
          }
        }
      }
      if (cue.style !== undefined && normalizeMaterialStyle(cue.style) === null) {
        findings.push({
          severity: 'error',
          kind: 'unknown_field',
          id: cue.id,
          tS: startT,
          message: `${cue.verb} "${cue.id}" has invalid style ${JSON.stringify(cue.style)}`,
          fix: 'use style: "wireframe" | "bbox" | "wireframe_bbox" | "solid"',
        })
      }
      if (Array.isArray(cue.matKeys)) {
        for (const mk of cue.matKeys) {
          if (!Array.isArray(mk) || mk.length < 2 || normalizeMaterialStyle(mk[1]) === null) {
            findings.push({
              severity: 'error',
              kind: 'unknown_field',
              id: cue.id,
              tS: startT,
              message: `${cue.verb} "${cue.id}" has invalid matKeys entry ${JSON.stringify(mk)}`,
              fix: 'each matKeys entry must be [tS, "solid"|"wireframe"|"bbox"|"wireframe_bbox"]',
            })
            break
          }
        }
      }
    } else if (cue.verb === 'text_card') {
      if (typeof cue.text !== 'string' || cue.text.trim().length === 0) {
        findings.push({
          severity: 'warn',
          kind: 'unknown_field',
          id: cue.id,
          tS: startT,
          message: `text_card "${cue.id}" has empty text`,
          fix: 'set non-empty text: "..." on the text_card cue',
        })
      }
    } else if (!hierarchy.byName.has(cueTarget) && !hierarchy.nodeByJointName.has(cueTarget)) {
      const hint = closestName(cueTarget, actorNames)
      findings.push({
        severity: 'error',
        kind: 'missing_target',
        id: cue.id,
        tS: startT,
        message: `cue "${cue.id}" targets unknown actor "${cueTarget}"`,
        fix: hint ? `replace target with "${hint}" or call reel_cast()` : 'call reel_cast() to see valid actor names',
      })
    }

    if (typeof cue.t === 'number') {
      if (cue.t < 0 || cue.t > durationS + 1e-3) {
        findings.push({
          severity: 'warn',
          kind: 'timing',
          id: cue.id,
          tS: cue.t,
          message: `cue "${cue.id}" timestamp t=${cue.t}s is outside [0, ${durationS}]`,
          fix: `set t within [0, ${durationS}]`,
        })
      }
    } else if (Array.isArray(cue.t) && (cue.t[1] <= cue.t[0] || cue.t[0] < 0 || cue.t[1] > durationS + 1e-3)) {
      findings.push({
        severity: 'warn',
        kind: 'timing',
        id: cue.id,
        tS: cue.t[0],
        message: `cue "${cue.id}" window [${cue.t[0]}, ${cue.t[1]}] is outside [0, ${durationS}]`,
        fix: `set t within [0, ${durationS}] with end > start`,
      })
    } else if (cue.t === undefined && cue.beats !== undefined) {
      if (!hasBpm) {
        findings.push({
          severity: 'warn',
          kind: 'timing',
          id: cue.id,
          tS: 0,
          message: `cue "${cue.id}" uses beats without reel.bpm set`,
          fix: 'set bpm (e.g. bpm: 120) on reel_direct or pass explicit t: [startS, endS]',
        })
      } else if (typeof cue.beats === 'number') {
        const s = beatToSeconds(cue.beats, spec.bpm!)
        if (s < 0 || s > durationS + 1e-3) {
          findings.push({
            severity: 'warn',
            kind: 'timing',
            id: cue.id,
            tS: round1(s),
            message: `cue "${cue.id}" beat ${cue.beats} (${round1(s)}s) is outside [0, ${durationS}]`,
            fix: `keep beats within [0, ${round1((durationS * spec.bpm!) / 60)}] or increase durationS`,
          })
        }
      } else if (Array.isArray(cue.beats) && cue.beats.length >= 2) {
        const s0 = beatToSeconds(cue.beats[0], spec.bpm!)
        const s1 = beatToSeconds(cue.beats[1], spec.bpm!)
        if (s1 <= s0 || s0 < 0 || s1 > durationS + 1e-3) {
          findings.push({
            severity: 'warn',
            kind: 'timing',
            id: cue.id,
            tS: round1(s0),
            message: `cue "${cue.id}" beats [${cue.beats[0]}, ${cue.beats[1]}] (${round1(s0)}–${round1(s1)}s) is outside [0, ${durationS}]`,
            fix: `keep beats within [0, ${round1((durationS * spec.bpm!) / 60)}] with end > start`,
          })
        }
      }
    }
  }

  for (const tc of spec.textCards ?? []) {
    if (!tc || tc.muted) continue
    if (typeof tc.text !== 'string' || tc.text.trim().length === 0) {
      findings.push({
        severity: 'warn',
        kind: 'unknown_field',
        id: tc.id,
        tS: Array.isArray(tc.t) ? tc.t[0] : 0,
        message: `textCard "${tc.id}" has empty text`,
        fix: 'set non-empty text: "..." on the textCard entry',
      })
    }
    if (Array.isArray(tc.t) && (tc.t[1] <= tc.t[0] || tc.t[0] < 0 || tc.t[1] > durationS + 1e-3)) {
      findings.push({
        severity: 'warn',
        kind: 'timing',
        id: tc.id,
        tS: tc.t[0],
        message: `textCard "${tc.id}" window [${tc.t[0]}, ${tc.t[1]}] is outside [0, ${durationS}]`,
        fix: `set t within [0, ${durationS}] with end > start`,
      })
    } else if (tc.t === undefined && Array.isArray(tc.beats) && !hasBpm) {
      findings.push({
        severity: 'warn',
        kind: 'timing',
        id: tc.id,
        tS: 0,
        message: `textCard "${tc.id}" uses beats without reel.bpm set`,
        fix: 'set bpm on reel_direct or pass explicit t: [startS, endS]',
      })
    }
  }

  for (const shot of spec.shots) {
    if (shot.muted) continue
    const [shotStart] = resolveShotWindow(shot, spec)
    if (typeof shot.subject === 'string' && shot.subject !== '__scene__' && !hierarchy.byName.has(shot.subject)) {
      const hint = closestName(shot.subject, actorNames)
      findings.push({
        severity: 'error',
        kind: 'missing_target',
        id: shot.id,
        tS: round1(shotStart),
        message: `shot "${shot.id}" targets unknown subject "${shot.subject}"`,
        fix: hint ? `replace subject with "${hint}" or "__scene__"` : 'use "__scene__" or call reel_cast()',
      })
    }
    if (typeof shot.endSubject === 'string' && shot.endSubject !== '__scene__' && !hierarchy.byName.has(shot.endSubject)) {
      const hint = closestName(shot.endSubject, actorNames)
      findings.push({
        severity: 'error',
        kind: 'missing_target',
        id: shot.id,
        tS: round1(shotStart),
        message: `shot "${shot.id}" targets unknown endSubject "${shot.endSubject}"`,
        fix: hint ? `replace endSubject with "${hint}" or "__scene__"` : 'use "__scene__" or call reel_cast()',
      })
    }
    if (Array.isArray(shot.t) && shot.t.length >= 2) {
      if (shot.t[1] <= shot.t[0] || shot.t[0] < 0 || shot.t[1] > durationS + 1e-3) {
        findings.push({
          severity: 'warn',
          kind: 'timing',
          id: shot.id,
          tS: shot.t[0],
          message: `shot "${shot.id}" window [${shot.t[0]}, ${shot.t[1]}] is outside [0, ${durationS}]`,
          fix: `set t within [0, ${durationS}] with end > start`,
        })
      }
    } else if (Array.isArray(shot.beats) && shot.beats.length >= 2) {
      if (!hasBpm) {
        findings.push({
          severity: 'warn',
          kind: 'timing',
          id: shot.id,
          tS: 0,
          message: `shot "${shot.id}" uses beats without reel.bpm set`,
          fix: 'set bpm (e.g. bpm: 120) on reel_direct or pass explicit t: [startS, endS]',
        })
      } else {
        const s0 = beatToSeconds(shot.beats[0], spec.bpm!)
        const s1 = beatToSeconds(shot.beats[1], spec.bpm!)
        if (s1 <= s0 || s0 < 0 || s1 > durationS + 1e-3) {
          findings.push({
            severity: 'warn',
            kind: 'timing',
            id: shot.id,
            tS: round1(s0),
            message: `shot "${shot.id}" beats [${shot.beats[0]}, ${shot.beats[1]}] (${round1(s0)}–${round1(s1)}s) is outside [0, ${durationS}]`,
            fix: `keep beats within [0, ${round1((durationS * spec.bpm!) / 60)}] with end > start`,
          })
        }
      }
    }
  }

  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

  const reportedGround = new Set<string>()
  const reportedFootFloat = new Set<string>()
  const reportedCollision = new Set<string>()
  const reportedHandDrift = new Set<string>()
  const reportedOcclusion = new Set<string>()
  const reportedFraming = new Set<string>()

  const hasShots = spec.shots.some((s) => !s.muted)

  const isMergedStaticBucket = (name: string): boolean => {
    const leaf = name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name
    return leaf.startsWith('__static_merged_')
  }
  const hasHumanoidFeetOrLegs = (n: ParsedActorNode): boolean => {
    if (
      isFootNodeName(n.nodeName) ||
      n.role?.startsWith('foot_') ||
      n.role?.startsWith('leg_') ||
      n.role?.endsWith('.sole')
    ) {
      return true
    }
    return n.children.some((c) => hasHumanoidFeetOrLegs(c))
  }

  // Dry-run double-rotation check on inclined joint frames (catches pre-rotated children inside tilted frames)
  for (const j of hierarchy.joints) {
    if (!j.frameTiltDeg || j.frameTiltDeg < 5) continue
    const jNode = j.nodePath ? hierarchy.byName.get(j.nodePath) : hierarchy.nodeByJointName.get(j.name)
    if (!jNode) continue
    for (const child of jNode.children) {
      if (child.localTiltDeg && child.localTiltDeg >= 5) {
        findings.push({
          severity: 'warn',
          kind: 'double_rotation',
          id: j.name,
          tS: 0,
          message: `joint "${j.name}" frame is tilted ${j.frameTiltDeg}° and child "${child.nodeName}" is also pre-rotated ${child.localTiltDeg}° (risk of double-tilt precession)`,
          fix: `keep "${child.nodeName}" un-rotated in local space and express the inclination once on "${j.name}"'s joint frame (or use axis="normal" on the tilted frame)`,
        })
      }
    }
  }

  // Identify top-level humanoid/biped actors resting on the floor at t=0 for foot-float checks
  // (mechanical rigs like gears/clocks/orreries AND seated/groundMode:'off' actors are skipped!)
  const nonStandingRoots = new Set<string>()
  for (const c of spec.cues) {
    if (c.muted) continue
    if (c.groundMode === 'seat' || c.groundMode === 'off' || c.seatAt !== undefined || c.airborne === true) {
      const k = c.target ?? c.actor ?? ''
      const n = k ? (hierarchy.byName.get(k) ?? hierarchy.nodeByJointName.get(k)) : null
      if (n) nonStandingRoots.add(n.rootPath)
    }
  }
  const groundedArticulatedRoots = new Set<string>()
  for (const top of hierarchy.topActors) {
    if (
      !nonStandingRoots.has(top.path) &&
      top.joints.length > 0 &&
      top.bboxMm.min[2] <= groundZ + 15 &&
      hasHumanoidFeetOrLegs(top)
    ) {
      groundedArticulatedRoots.add(top.path)
    }
  }

  // Check for scale + active IK (hand_lock / foot_lock) overlap on the same actor
  const scaleCues = spec.cues.filter((c) => !c.muted && c.verb === 'scale' && c.target)
  const ikCues = spec.cues.filter((c) => !c.muted && (c.verb === 'hand_lock' || c.verb === 'foot_lock'))
  for (const sc of scaleCues) {
    const [st0, st1] = resolveCueWindow(sc, spec)
    for (const ik of ikCues) {
      const ikTarget = ik.target ?? (typeof ik.from === 'string' ? ik.from : '')
      if (!ikTarget) continue
      const sameRoot =
        ikTarget === sc.target ||
        ikTarget.startsWith(`${sc.target}/`) ||
        hierarchy.byName.get(ikTarget)?.rootPath === hierarchy.byName.get(sc.target!)?.rootPath
      if (!sameRoot) continue
      const [it0, it1] = resolveCueWindow(ik, spec)
      if (st0 < it1 && it0 < st1) {
        findings.push({
          severity: 'warn',
          kind: 'scale_ik_conflict',
          id: sc.id,
          tS: round1(Math.max(st0, it0)),
          message: `scale cue "${sc.id}" overlaps active ${ik.verb} "${ik.id}" on "${sc.target}"`,
          fix: 'avoid scaling a rig while 2-bone IK is locked, or end the IK cue before scaling',
        })
      }
    }
  }

  // Check move cues with explicit waypoint rz for >75° divergence from waypoint velocity (unless autoYaw is set)
  const forwardAxisYaw = (axis?: ForwardAxis): number => {
    switch (axis) {
      case '+X': return 0
      case '-X': return 180
      case '-Y': return -90
      case '+Y':
      default: return 90
    }
  }
  const normDeltaDeg = (deg: number): number => {
    let d = ((deg + 180) % 360 + 360) % 360 - 180
    if (d === -180) d = 180
    return d
  }
  for (const cue of spec.cues) {
    if (cue.muted || cue.verb !== 'move' || cue.autoYaw) continue
    if (!Array.isArray(cue.waypoints) || cue.waypoints.length < 2) continue
    const sortedWp = [...cue.waypoints].sort((a, b) => a[0] - b[0])
    const restOffset = forwardAxisYaw(cue.forwardAxis ?? '+Y')
    for (let i = 0; i < sortedWp.length - 1; i++) {
      const w0 = sortedWp[i]!
      const w1 = sortedWp[i + 1]!
      const dx = w1[1] - w0[1]
      const dy = w1[2] - w0[2]
      if (Math.hypot(dx, dy) < 50) continue
      const explicitRz =
        w0.length >= 5 && typeof w0[4] === 'number' && Number.isFinite(w0[4])
          ? w0[4]
          : w1.length >= 5 && typeof w1[4] === 'number' && Number.isFinite(w1[4])
            ? w1[4]
            : null
      if (explicitRz === null) continue
      const headingDeg = (Math.atan2(dy, dx) * 180) / Math.PI
      const expectedRz = normDeltaDeg(headingDeg - restOffset)
      const diff = Math.abs(normDeltaDeg(explicitRz - expectedRz))
      if (diff > 75) {
        findings.push({
          severity: 'warn',
          kind: 'wrong_facing',
          id: cue.id,
          tS: round1(w0[0]),
          message: `move cue "${cue.id}" explicit rz=${round1(explicitRz)}° diverges ${round1(diff)}° from waypoint velocity (expected ~${round1(expectedRz)}° for forwardAxis="${cue.forwardAxis ?? '+Y'}")`,
          fix: `set autoYaw: true on "${cue.id}" or update waypoint rz to ~${round1(expectedRz)}°`,
        })
        break
      }
    }
  }

  const optics: Array<{ shotId: string; tS: number } & ReelDofMetrics> = []
  const recordedOpticsShots = new Set<string>()
  const reportedThinDof = new Set<string>()
  const ikResidualMap = new Map<string, IkResidualEntry>()

  // 2. Kinematic sampling at `hz`
  for (let s = 0; s < samples; s++) {
    const tS = samples === 1 ? 0 : (durationS * s) / (samples - 1)
    const frame = evaluateReelAt(spec, hierarchy, tS, { actionClips: opts?.actionClips })
    if (frame.ikResiduals) {
      for (const r of frame.ikResiduals) {
        const prev = ikResidualMap.get(r.cueId)
        if (!prev) {
          ikResidualMap.set(r.cueId, {
            cueId: r.cueId,
            maxErrorMm: round1(r.errorMm),
            clamped: r.clamped,
            targetReachMm: round1(r.targetReachMm),
            maxReachMm: round1(r.maxReachMm),
          })
        } else {
          if (r.errorMm > prev.maxErrorMm) prev.maxErrorMm = round1(r.errorMm)
          if (r.clamped) prev.clamped = true
          if (r.targetReachMm > prev.targetReachMm) prev.targetReachMm = round1(r.targetReachMm)
        }
      }
    }
    const poses = [...frame.actors.values()]

    // Build leaf/mesh collider set so articulated skeletons test true limb geometry
    // (skipping hidden swap variants, non-mesh IK anchors, compressed __static_merged_* whole-scene AABB buckets,
    //  and giant outer-envelope parent groups when children are materialized).
    const colliders: ActorPose[] = []
    for (const p of poses) {
      if (!p.visible) continue
      const node = hierarchy.byName.get(p.name)
      if (!node || node.isAnchor) continue
      if (isMergedStaticBucket(node.nodeName) || isMergedStaticBucket(p.name)) continue
      const hasMaterializedChild = node.children.some((c) => !c.isAnchor && frame.actors.has(c.path))
      if (node.directMeshBboxMm !== null || !hasMaterializedChild) {
        colliders.push(p)
      }
    }

    // Ground clamp & foot-contact checks per top-level actor
    for (const top of hierarchy.topActors) {
      const rootPose = frame.actors.get(top.path)
      if (!rootPose || !rootPose.visible) continue

      const descendants = poses.filter((p) => p.rootPath === top.path && p.visible)
      const anyMoved = descendants.some((p) => p.moved)
      if (!anyMoved) continue

      // Lowest animated Z across the entire FK-propagated character subtree
      let lowestZ = rootPose.worldBboxMm.min[2]
      let lowestFootZ: number | null = null
      for (const p of descendants) {
        const node = hierarchy.byName.get(p.name)
        if (!node) continue
        if (!node.isAnchor && p.worldBboxMm.min[2] < lowestZ) lowestZ = p.worldBboxMm.min[2]
        if (isFootNodeName(node.nodeName) || node.role?.startsWith('foot_') || node.role?.endsWith('.sole')) {
          const zVal = node.isAnchor ? p.worldOriginMm[2] : p.worldBboxMm.min[2]
          lowestFootZ = lowestFootZ === null ? zVal : Math.min(lowestFootZ, zVal)
        }
      }

      if (!rootPose.groundClamped && !rootPose.footContact && lowestZ < groundZ - 2 && !reportedGround.has(top.path)) {
        reportedGround.add(top.path)
        findings.push({
          severity: 'warn',
          kind: 'ground_clamp',
          id: top.path,
          tS: round1(tS),
          message: `"${top.path}" dips ${round1(groundZ - lowestZ)} mm below floor at t=${round1(tS)}s`,
          fix: `add "groundClamp": true or "footContact": true on "${top.path}"'s cue, or raise its Z offset`,
        })
      }

      // Foot-float advisory on articulated grounded characters during knee bends / dips
      if (
        groundedArticulatedRoots.has(top.path) &&
        !rootPose.footContact &&
        !rootPose.hasVerticalLift &&
        !reportedFootFloat.has(top.path)
      ) {
        const hasChildJointMotion = descendants.some((p) => p.name !== top.path && p.localMoved)
        const footZ = lowestFootZ ?? lowestZ
        if (hasChildJointMotion && footZ > groundZ + 25) {
          reportedFootFloat.add(top.path)
          findings.push({
            severity: 'warn',
            kind: 'foot_contact',
            id: top.path,
            tS: round1(tS),
            message: `"${top.path}" feet float ${round1(footZ - groundZ)} mm above floor during pose at t=${round1(tS)}s`,
            fix: `set "footContact": true on "${top.path}"'s move/pose_frame/couple_orbit cue to keep feet planted on z=${round1(groundZ)}`,
          })
        }
      }
    }

    // Inter-character & body-vs-static FK collision checks
    for (let i = 0; i < colliders.length; i++) {
      const a = colliders[i]!
      if (!a.moved) continue
      const rootPoseA = frame.actors.get(a.rootPath)
      const nodeA = hierarchy.byName.get(a.name)
      if (!nodeA) continue

      for (let j = 0; j < colliders.length; j++) {
        if (i === j) continue
        const b = colliders[j]!
        // Skip ALL intra-character sibling / ancestor / descendant joint pairs!
        if (a.rootPath === b.rootPath) continue

        const rootPoseB = frame.actors.get(b.rootPath)
        // Skip deliberate attach pairs (at node or root level)
        if (
          a.attachedTo === b.name ||
          b.attachedTo === a.name ||
          rootPoseA?.attachedTo === b.rootPath ||
          rootPoseB?.attachedTo === a.rootPath
        ) {
          continue
        }
        // Skip intentional couple_orbit contact pairs
        if (
          rootPoseA?.coupledWith.includes(b.rootPath) ||
          rootPoseB?.coupledWith.includes(a.rootPath)
        ) {
          continue
        }

        // Deduplicate by top-level character pair so one body collision doesn't emit 50 limb findings
        const rootPair = pairKey(a.rootPath, b.rootPath)
        if (reportedCollision.has(rootPair)) continue

        const nodeB = hierarchy.byName.get(b.name)
        if (!nodeB) continue
        const restBoxA = nodeA.directMeshBboxMm ?? nodeA.bboxMm
        const restBoxB = nodeB.directMeshBboxMm ?? nodeB.bboxMm
        // Ignore pairs that already overlapped at t=0 rest pose
        if (aabbOverlap(restBoxA, restBoxB)) continue

        const liveBoxA = a.directWorldBboxMm ?? a.worldBboxMm
        const liveBoxB = b.directWorldBboxMm ?? b.worldBboxMm
        if (aabbOverlap(liveBoxA, liveBoxB)) {
          reportedCollision.add(rootPair)
          findings.push({
            severity: 'warn',
            kind: 'collision',
            id: a.name,
            tS: round1(tS),
            message: `"${a.name}" collides with "${b.name}" at t=${round1(tS)}s`,
            fix: `increase clearance, add arcMm lift, or adjust waypoints/separationMm on "${a.rootPath}"`,
          })
        }
      }
    }

    // Hand-link drift checks for couple / couple_orbit & hand_lock cues
    for (const hl of frame.handLinks) {
      if (reportedHandDrift.has(hl.cueId)) continue
      let gap: number
      if (hl.fromPointMm && hl.targetPointMm) {
        gap = Math.hypot(
          hl.fromPointMm[0] - hl.targetPointMm[0],
          hl.fromPointMm[1] - hl.targetPointMm[1],
          hl.fromPointMm[2] - hl.targetPointMm[2],
        )
      } else {
        const pFrom = frame.actors.get(hl.fromPath)
        const pTo = frame.actors.get(hl.toPath)
        if (!pFrom || !pTo) continue
        gap = aabbDistance(pFrom.worldBboxMm, pTo.worldBboxMm)
      }
      if (gap > hl.maxDriftMm) {
        reportedHandDrift.add(hl.cueId)
        findings.push({
          severity: 'warn',
          kind: 'hand_drift',
          id: hl.cueId,
          tS: round1(tS),
          message: `handLink "${hl.fromPath}" ↔ "${hl.toPath}" drifted ${round1(gap)} mm apart (max ${hl.maxDriftMm} mm) at t=${round1(tS)}s`,
          fix: `adjust separationMm or arm pose angles on "${hl.cueId}" so linked hands stay within ${hl.maxDriftMm} mm`,
        })
      }
    }

    // Camera sightline & framing checks (only when shots exist)
    if (hasShots) {
      const cam = evaluateCameraAt(spec, hierarchy, frame, tS)
      const shotId = cam.shotId ?? 'camera'
      const shot = spec.shots.find((sh) => sh.id === shotId)
      const subjectPath =
        shot && typeof shot.subject === 'string' && shot.subject !== '__scene__'
          ? hierarchy.byName.get(shot.subject)?.path ?? null
          : null
      const subjectRoot =
        subjectPath ? hierarchy.byName.get(subjectPath)?.rootPath ?? subjectPath : null

      // Sightline occlusion (test leaf mesh colliders — never giant enclosing root/cavern bboxes —
      // skipping thin ground slabs, merged static buckets, shells containing eye/target, and sightlineClearance:'off').
      const pointInsideBox = (pt: Vec3, b: BboxMm, margin = 0): boolean =>
        pt[0] >= b.min[0] - margin &&
        pt[0] <= b.max[0] + margin &&
        pt[1] >= b.min[1] - margin &&
        pt[1] <= b.max[1] + margin &&
        pt[2] >= b.min[2] - margin &&
        pt[2] <= b.max[2] + margin

      if (!reportedOcclusion.has(shotId) && shot?.sightlineClearance !== 'off') {
        for (const c of colliders) {
          if (subjectRoot && (c.name === subjectRoot || c.rootPath === subjectRoot)) continue
          const box = c.directWorldBboxMm ?? c.worldBboxMm
          // Skip thin floor slabs and enclosing diorama shells that contain eye or target
          if (box.max[2] - box.min[2] < 40) continue
          if (pointInsideBox(cam.targetMm, box, 10) || pointInsideBox(cam.eyeMm, box, 10)) continue
          if (segmentIntersectsBox(cam.eyeMm, cam.targetMm, box)) {
            reportedOcclusion.add(shotId)
            findings.push({
              severity: 'warn',
              kind: 'camera_occlusion',
              id: shotId,
              tS: round1(tS),
              message: `shot "${shotId}" occluded by "${c.name}" at t=${round1(tS)}s`,
              fix: `adjust "${shotId}" azimuth/elevation around "${c.name}" or set sightlineClearance: "off" if foreground framing is intentional`,
            })
            break
          }
        }
      }

      // Deterministic thin-lens Depth-of-Field (Tiefenschärfe) telemetry
      if (cam.dof && !recordedOpticsShots.has(shotId)) {
        recordedOpticsShots.add(shotId)
        optics.push({ shotId, tS: round1(tS), ...cam.dof })
      }
      if (cam.dof && !reportedThinDof.has(shotId) && cam.dof.dofSpanMm !== null && cam.dof.dofSpanMm < 5) {
        reportedThinDof.add(shotId)
        findings.push({
          severity: 'warn',
          kind: 'optics',
          id: shotId,
          tS: round1(tS),
          message: `shot "${shotId}" has razor-thin DoF span (${cam.dof.dofSpanMm}mm at f/${cam.dof.fStop}, ${cam.dof.lensMm}mm)`,
          fix: `stop down dof.fStop (e.g. f/4..f/8) or adjust dof.observerScale if macro blur is too extreme`,
        })
      }

      // Vertical screen framing ratio
      if (!reportedFraming.has(shotId) && subjectPath) {
        const dist = Math.max(
          1,
          Math.hypot(
            cam.eyeMm[0] - cam.targetMm[0],
            cam.eyeMm[1] - cam.targetMm[1],
            cam.eyeMm[2] - cam.targetMm[2],
          ),
        )
        const visibleHeight = 2 * dist * Math.tan((cam.fovDeg * Math.PI) / 360)
        const coverage = (2 * cam.subjectRadiusMm) / Math.max(1, visibleHeight)
        if (coverage < 0.14) {
          reportedFraming.add(shotId)
          findings.push({
            severity: 'warn',
            kind: 'framing',
            id: shotId,
            tS: round1(tS),
            message: `shot "${shotId}" frames subject very small (${Math.round(coverage * 100)}% height) at t=${round1(tS)}s`,
            fix: `tighten framing to "medium" or "closeup" or increase lensMm`,
          })
        } else if (coverage > 0.96) {
          reportedFraming.add(shotId)
          findings.push({
            severity: 'warn',
            kind: 'framing',
            id: shotId,
            tS: round1(tS),
            message: `shot "${shotId}" crops subject tightly (${Math.round(coverage * 100)}% height) at t=${round1(tS)}s`,
            fix: `widen framing to "wide" or decrease lensMm`,
          })
        }
      }
    }
  }

  // Per-shot midpoint camera telemetry (exact eye/target/distance/lens/fill%) for blind/text-only models
  const shotTelemetry: ReelShotTelemetry[] = []
  for (const shot of spec.shots) {
    if (shot.muted) continue
    const [s0, s1] = resolveShotWindow(shot, spec)
    const midT = Math.max(0, Math.min(durationS, (s0 + s1) / 2))
    const midFrame = evaluateReelAt(spec, hierarchy, midT, { actionClips: opts?.actionClips })
    const cam = evaluateCameraAt(spec, hierarchy, midFrame, midT)
    const distMm = round1(
      Math.hypot(
        cam.eyeMm[0] - cam.targetMm[0],
        cam.eyeMm[1] - cam.targetMm[1],
        cam.eyeMm[2] - cam.targetMm[2],
      ),
    )
    const visibleHeight = 2 * Math.max(1, distMm) * Math.tan((cam.fovDeg * Math.PI) / 360)
    const fillPct = Math.round(((2 * cam.subjectRadiusMm) / Math.max(1, visibleHeight)) * 100)

    let cropWidth9x16Mm: number | undefined
    let cropHeight9x16Mm: number | undefined
    let inSafe9x16: boolean | undefined
    let clippedNodes9x16: string[] | undefined

    const want9x16 = spec.safeFrame === '9:16' || (Array.isArray(shot.keepInFrame) && shot.keepInFrame.length > 0)
    if (want9x16) {
      cropHeight9x16Mm = round1(visibleHeight)
      cropWidth9x16Mm = round1(visibleHeight * (9 / 16))
      const fx = cam.targetMm[0] - cam.eyeMm[0]
      const fy = cam.targetMm[1] - cam.eyeMm[1]
      const fz = cam.targetMm[2] - cam.eyeMm[2]
      const fLen = Math.max(1e-3, Math.hypot(fx, fy, fz))
      const fwd: Vec3 = [fx / fLen, fy / fLen, fz / fLen]
      // Right = normalize(fwd x worldUp(0,0,1))
      let rx = fwd[1]
      let ry = -fwd[0]
      let rLen = Math.hypot(rx, ry)
      if (rLen < 1e-4) {
        rx = 1
        ry = 0
        rLen = 1
      }
      const right: Vec3 = [rx / rLen, ry / rLen, 0]
      const up: Vec3 = [
        right[1] * fwd[2] - right[2] * fwd[1],
        right[2] * fwd[0] - right[0] * fwd[2],
        right[0] * fwd[1] - right[1] * fwd[0],
      ]
      const tanHalfV = Math.tan((cam.fovDeg * Math.PI) / 360)
      const tanHalfH9x16 = tanHalfV * (9 / 16)

      const checkList =
        Array.isArray(shot.keepInFrame) && shot.keepInFrame.length > 0
          ? shot.keepInFrame
          : typeof shot.subject === 'string' && shot.subject !== '__scene__'
            ? [shot.subject]
            : []
      const clipped: string[] = []
      for (const name of checkList) {
        const node = hierarchy.byName.get(name) ?? hierarchy.nodeByJointName.get(name)
        if (!node) continue
        const pose = midFrame.actors.get(node.path)
        const box = pose ? pose.worldBboxMm : node.bboxMm
        const cx = (box.min[0] + box.max[0]) * 0.5
        const cy = (box.min[1] + box.max[1]) * 0.5
        const cz = (box.min[2] + box.max[2]) * 0.5
        const dx = cx - cam.eyeMm[0]
        const dy = cy - cam.eyeMm[1]
        const dz = cz - cam.eyeMm[2]
        const depth = dx * fwd[0] + dy * fwd[1] + dz * fwd[2]
        const px = dx * right[0] + dy * right[1] + dz * right[2]
        const py = dx * up[0] + dy * up[1] + dz * up[2]
        const halfW = 0.5 * Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1])
        const halfH = 0.5 * (box.max[2] - box.min[2])
        const maxX = depth * tanHalfH9x16
        const maxY = depth * tanHalfV
        if (depth <= 10 || Math.abs(px) + halfW * 0.7 > maxX || Math.abs(py) + halfH * 0.7 > maxY) {
          clipped.push(name)
        }
      }
      inSafe9x16 = clipped.length === 0
      if (clipped.length > 0) {
        clippedNodes9x16 = clipped
        if (Array.isArray(shot.keepInFrame) && shot.keepInFrame.length > 0) {
          findings.push({
            severity: 'warn',
            kind: 'framing',
            id: shot.id,
            tS: round1(midT),
            message: `shot "${shot.id}" clips keepInFrame node(s) [${clipped.join(', ')}] outside 9:16 vertical safe-frame (${cropWidth9x16Mm}x${cropHeight9x16Mm} mm) at t=${round1(midT)}s`,
            fix: `pull camera back, widen lensMm, or adjust aimOffsetMm so [${clipped.join(', ')}] fit inside ${cropWidth9x16Mm} mm width`,
          })
        }
      }
    }

    shotTelemetry.push({
      id: shot.id,
      move: shot.move,
      eyeMm: [round1(cam.eyeMm[0]), round1(cam.eyeMm[1]), round1(cam.eyeMm[2])],
      targetMm: [round1(cam.targetMm[0]), round1(cam.targetMm[1]), round1(cam.targetMm[2])],
      distMm,
      lensMm: round1(cam.lensMm),
      fillPct,
      ...(cropWidth9x16Mm !== undefined ? { cropWidth9x16Mm, cropHeight9x16Mm, inSafe9x16 } : {}),
      ...(clippedNodes9x16 ? { clippedNodes9x16 } : {}),
    })
  }

  // Wave-aliasing check against stop-motion stepFps (Nyquist & integer-phase lock)
  if (typeof spec.stepFps === 'number' && Number.isFinite(spec.stepFps) && spec.stepFps > 0) {
    const dt = 1 / spec.stepFps
    for (const cue of spec.cues) {
      if (cue.muted) continue
      const candidatePeriods: number[] = []
      if (typeof cue.periodS === 'number' && Number.isFinite(cue.periodS) && cue.periodS > 0) {
        candidatePeriods.push(cue.periodS)
      }
      if (cue.flicker && typeof cue.flicker.periodS === 'number' && Number.isFinite(cue.flicker.periodS) && cue.flicker.periodS > 0) {
        candidatePeriods.push(cue.flicker.periodS)
      }
      if (hasBpm && typeof cue.periodBeats === 'number' && cue.periodBeats > 0) {
        candidatePeriods.push(beatToSeconds(cue.periodBeats, spec.bpm!))
      }
      for (const pS of candidatePeriods) {
        const ticksPerCycle = pS * spec.stepFps
        const nearAliased = ticksPerCycle < 2.0 - 1e-4
        const phaseRatio = dt / pS
        const phaseLock = phaseRatio >= 0.95 && Math.abs(phaseRatio - Math.round(phaseRatio)) < 0.05
        if (nearAliased || phaseLock) {
          const [w0] = resolveCueWindow(cue, spec)
          findings.push({
            severity: 'warn',
            kind: 'timing',
            id: cue.id,
            tS: round1(w0),
            message: `cue "${cue.id}" periodS=${round1(pS)}s aliases against stepFps=${spec.stepFps} (${round1(ticksPerCycle)} ticks/cycle — wave may freeze or strobe)`,
            fix: `increase periodS to >= ${round1(2.5 * dt)}s (e.g. non-integer multiple of ${round1(dt)}s) or raise stepFps`,
          })
          break
        }
      }
    }
  }

  // Dead-cue audit: detect any unmuted cue targeting 0 nodes OR producing 0.0 mm / 0.0° delta across the reel
  const deadCues: DeadCueEntry[] = []
  const auditTimes = [0, durationS * 0.25, durationS * 0.5, durationS * 0.75, durationS]
  const auditFrames = auditTimes.map((t) => evaluateReelAt(spec, hierarchy, t, { actionClips: opts?.actionClips }))
  for (const cue of spec.cues) {
    if (cue.muted || cue.verb === 'text_card') continue
    const cueTarget = cue.target ?? cue.actor ?? ''
    if (cue.verb === 'light_cue') {
      if (!lightNames.includes(cueTarget)) {
        deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget, reason: 'light target not found in scene' })
      }
      continue
    }
    if (cue.verb === 'hide' || cue.verb === 'material' || cue.verb === 'wireframe' || cue.verb === 'glow') {
      const names: string[] = []
      if (typeof cue.target === 'string' && cue.target.trim()) names.push(cue.target.trim())
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === 'string' && tn.trim()) names.push(tn.trim())
        }
      }
      const matched = names.filter((n) => hierarchy.byName.has(n))
      if (matched.length === 0) {
        deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget || names.join(','), reason: 'target not found (0 nodes)' })
      }
      continue
    }
    if (cue.verb === 'express') {
      const actorNode = hierarchy.byName.get(cueTarget)
      if (!actorNode) {
        deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget, reason: 'target actor not found' })
      }
      continue
    }
    if (cue.verb === 'swap') {
      const variants = Array.isArray(cue.variants) ? cue.variants : []
      const anyFound = variants.some((v) => hierarchy.byName.has(v) || (cueTarget && hierarchy.byName.has(`${cueTarget}/${v}`)))
      if (!anyFound) {
        deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget, reason: 'no swap variants resolved (0 nodes)' })
      }
      continue
    }
    // Motion / articulation cues: check target resolution AND whether any targeted node/joint actually moves
    const probePaths: string[] = []
    if (cue.verb === 'pose') {
      const res = resolvePoseTarget(hierarchy, cueTarget, cue.joint)
      if (res) probePaths.push(res.node.path)
    } else if (cue.verb === 'pose_frame' || cue.verb === 'action' || cue.verb === 'breathe') {
      const actorNode = hierarchy.byName.get(cueTarget)
      if (actorNode) {
        const prefix = `${actorNode.path}/`
        for (const j of hierarchy.joints) {
          if (j.nodePath === actorNode.path || (j.nodePath && j.nodePath.startsWith(prefix))) {
            probePaths.push(j.nodePath)
          }
        }
        if (probePaths.length === 0) probePaths.push(actorNode.path)
      }
    } else if (cue.verb === 'hand_lock') {
      const fromName = typeof cue.from === 'string' && cue.from.trim() ? cue.from.trim() : cueTarget
      const fromNode = hierarchy.byName.get(fromName) ?? hierarchy.nodeByJointName.get(fromName)
      if (fromNode) probePaths.push(fromNode.path)
    } else if (cue.verb === 'couple' || cue.verb === 'couple_orbit') {
      const a0 = cue.actors?.[0] ?? cueTarget
      const a1 = cue.actors?.[1] ?? cue.partner ?? ''
      const n0 = hierarchy.byName.get(a0)
      const n1 = hierarchy.byName.get(a1)
      if (n0) probePaths.push(n0.path)
      if (n1) probePaths.push(n1.path)
    } else {
      const n = hierarchy.byName.get(cueTarget) ?? hierarchy.nodeByJointName.get(cueTarget)
      if (n) probePaths.push(n.path)
    }

    if (probePaths.length === 0) {
      deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget, reason: 'target not found (0 nodes)' })
      continue
    }

    // Check max position / rotation / scale delta across audit samples + cue window endpoints
    const [cw0, cw1] = resolveCueWindow(cue, spec)
    const cueFrames = [
      ...auditFrames,
      evaluateReelAt(spec, hierarchy, Math.max(0, Math.min(durationS, cw0)), { actionClips: opts?.actionClips }),
      evaluateReelAt(spec, hierarchy, Math.max(0, Math.min(durationS, (cw0 + cw1) / 2)), { actionClips: opts?.actionClips }),
      evaluateReelAt(spec, hierarchy, Math.max(0, Math.min(durationS, cw1)), { actionClips: opts?.actionClips }),
    ]
    let maxPosMm = 0
    let maxRotDeg = 0
    let maxScaleDelta = 0
    for (const p of probePaths) {
      for (const fr of cueFrames) {
        const pose = fr.actors.get(p)
        if (!pose) continue
        const dOff = Math.hypot(pose.offsetMm[0], pose.offsetMm[1], pose.offsetMm[2])
        if (dOff > maxPosMm) maxPosMm = dOff
        const dRot =
          Math.abs(pose.rotationDeg[0]) +
          Math.abs(pose.rotationDeg[1]) +
          Math.abs(pose.rotationDeg[2]) +
          (pose.axisRotations?.reduce((acc, ar) => acc + Math.abs(ar.deg), 0) ?? 0)
        if (dRot > maxRotDeg) maxRotDeg = dRot
        const dSc = Math.abs(pose.scale - 1)
        if (dSc > maxScaleDelta) maxScaleDelta = dSc
      }
      if (maxPosMm > 0.05 || maxRotDeg > 0.05 || maxScaleDelta > 1e-4) break
    }
    if (maxPosMm <= 0.05 && maxRotDeg <= 0.05 && maxScaleDelta <= 1e-4) {
      deadCues.push({
        id: cue.id,
        verb: cue.verb,
        target: cueTarget,
        reason: '0.0 mm / 0.0° delta across reel',
      })
    }
  }

  // Optional post-FK/IK numeric motion probe (<15 ms)
  let motionProbe: MotionProbeReport | undefined
  const wantProbe =
    (Array.isArray(opts?.probeTimes) && opts.probeTimes.length > 0) ||
    (Array.isArray(opts?.probeNodes) && opts.probeNodes.length > 0)
  if (wantProbe) {
    const rawTimes =
      Array.isArray(opts?.probeTimes) && opts.probeTimes.length > 0
        ? opts.probeTimes.slice(0, 20).map((t) => round1(Math.max(0, Math.min(durationS, t))))
        : [0, round1(durationS * 0.5), round1(durationS)]
    const probedFrames = rawTimes.map((t) => ({
      tS: t,
      frame: evaluateReelAt(spec, hierarchy, t, { actionClips: opts?.actionClips }),
    }))
    const requestedNodes =
      Array.isArray(opts?.probeNodes) && opts.probeNodes.length > 0
        ? opts.probeNodes
        : hierarchy.topActors.map((a) => a.path)

    const nodeReports: MotionProbeNodeReport[] = []
    for (const reqName of requestedNodes) {
      const node = hierarchy.byName.get(reqName) ?? hierarchy.nodeByJointName.get(reqName)
      if (!node) continue
      const nodeSamples: MotionProbeSample[] = []
      let maxDeltaMm = 0
      let firstOrigin: Vec3 | null = null
      for (const { tS, frame } of probedFrames) {
        const pose = frame.actors.get(node.path)
        const wo: Vec3 = pose
          ? [round1(pose.worldOriginMm[0]), round1(pose.worldOriginMm[1]), round1(pose.worldOriginMm[2])]
          : [round1(node.originMm[0]), round1(node.originMm[1]), round1(node.originMm[2])]
        const wc: Vec3 = pose
          ? [round1(pose.worldCenterMm[0]), round1(pose.worldCenterMm[1]), round1(pose.worldCenterMm[2])]
          : [round1(node.centerMm[0]), round1(node.centerMm[1]), round1(node.centerMm[2])]
        if (!firstOrigin) firstOrigin = wo
        else {
          const d = Math.hypot(wo[0] - firstOrigin[0], wo[1] - firstOrigin[1], wo[2] - firstOrigin[2])
          if (d > maxDeltaMm) maxDeltaMm = d
        }
        nodeSamples.push({
          tS,
          worldOriginMm: wo,
          worldCenterMm: wc,
          visible: pose ? pose.visible : true,
          rotationDeg: pose
            ? [round1(pose.rotationDeg[0]), round1(pose.rotationDeg[1]), round1(pose.rotationDeg[2])]
            : [0, 0, 0],
        })
      }
      nodeReports.push({
        node: reqName,
        path: node.path,
        samples: nodeSamples,
        motionDeltaMm: round1(maxDeltaMm),
      })
    }

    const pairwise: MotionProbePairwiseReport[] = []
    if (nodeReports.length >= 2) {
      for (let i = 0; i < nodeReports.length; i++) {
        for (let j = i + 1; j < nodeReports.length; j++) {
          const a = nodeReports[i]!
          const b = nodeReports[j]!
          const distancesMm: Array<{ tS: number; distMm: number }> = []
          let minD = Infinity
          let maxD = 0
          for (let k = 0; k < rawTimes.length; k++) {
            const sa = a.samples[k]!
            const sb = b.samples[k]!
            const d = round1(
              Math.hypot(
                sa.worldOriginMm[0] - sb.worldOriginMm[0],
                sa.worldOriginMm[1] - sb.worldOriginMm[1],
                sa.worldOriginMm[2] - sb.worldOriginMm[2],
              ),
            )
            distancesMm.push({ tS: rawTimes[k]!, distMm: d })
            if (d < minD) minD = d
            if (d > maxD) maxD = d
          }
          pairwise.push({
            from: a.node,
            to: b.node,
            minDistMm: Number.isFinite(minD) ? minD : 0,
            maxDistMm: maxD,
            distancesMm,
          })
        }
      }
    }

    motionProbe = {
      times: rawTimes,
      nodes: nodeReports,
      ...(pairwise.length > 0 ? { pairwise } : {}),
    }
  }

  // Hardware-agnostic export budget advisories (prevents EEVEE shadow-pool overflow & mega-node export thrash)
  const punctualLightCount = hierarchy.lights.filter((l) => l.type !== 'directional').length
  if (punctualLightCount > 6) {
    findings.push({
      severity: 'warn',
      kind: 'export_budget',
      id: '__lights__',
      tS: 0,
      message: `Scene has ${punctualLightCount} punctual lights (recommended <= 6; export caps shadow casting to the top 6 brightest key lights to prevent EEVEE shadow-pool overflow)`,
      fix: 'keep <= 6 punctual lights for key/street illumination and use verb: "glow" (emissive meshes) for beacons, taillights, LEDs, and bulbs',
    })
  }
  const totalMeshNodes = hierarchy.topActors.reduce((acc, a) => acc + a.meshCount, 0)
  if (totalMeshNodes > 1200) {
    findings.push({
      severity: 'warn',
      kind: 'export_budget',
      id: '__meshes__',
      tS: 0,
      message: `Scene has ${totalMeshNodes} mesh nodes (draw-call pressure slows viewport & MP4 export)`,
      fix: 'run sprue_compress(action="apply") to merge static set/prop meshes before reel_export',
    })
  }
  const hasGlobalJitter =
    (typeof spec.jitterMm === 'number' && spec.jitterMm > 0) ||
    (typeof spec.jitterDeg === 'number' && spec.jitterDeg > 0)
  if (hasGlobalJitter && totalMeshNodes > 800) {
    findings.push({
      severity: 'warn',
      kind: 'export_budget',
      id: '__jitter__',
      tS: 0,
      message: `Stop-motion jitter (jitterMm=${spec.jitterMm ?? 0}, jitterDeg=${spec.jitterDeg ?? 0}) is enabled on a ${totalMeshNodes}-mesh scene, increasing per-frame sync & export size`,
      fix: 'omit jitterMm/jitterDeg on large multi-actor sets unless stop-motion puppet shake is explicitly requested',
    })
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length
  const warnCount = findings.filter((f) => f.severity === 'warn').length
  const elapsedMs = round1(performance.now() - tStart)

  const ikResiduals = [...ikResidualMap.values()]

  return {
    ok: errorCount === 0,
    scene,
    reel: spec.name,
    durationS,
    sampleHz: hz,
    samples,
    elapsedMs,
    errorCount,
    warnCount,
    findings,
    ...(deadCues.length > 0 ? { deadCues } : {}),
    ...(ikResiduals.length > 0 ? { ikResiduals } : {}),
    ...(motionProbe ? { motionProbe } : {}),
    ...(optics.length > 0 ? { optics } : {}),
    ...(shotTelemetry.length > 0 ? { shotTelemetry } : {}),
  }
}
