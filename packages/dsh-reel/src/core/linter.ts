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
  type BboxMm,
  type LintFinding,
  type ReelCheckReport,
  type ReelSpec,
  type Vec3,
} from '../shared/types.ts'
import type { ParsedGlbHierarchy } from './cast.ts'
import { evaluateCameraAt } from './camera.ts'
import {
  evaluateReelAt,
  isFootNodeName,
  resolvePoseTarget,
  resolveScopedJoint,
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

export function lintReel(
  scene: string,
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  sampleHz = 10,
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
  for (const cue of spec.cues) {
    if (cue.muted) continue
    const startT = typeof cue.t === 'number' ? cue.t : (cue.t?.[0] ?? 0)

    if (cue.verb === 'light_cue') {
      if (!lightNames.includes(cue.target)) {
        const hint = closestName(cue.target, lightNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `light_cue "${cue.id}" targets unknown light "${cue.target}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast() to list lights` : 'call reel_cast() — scene has no punctual lights',
        })
      }
    } else if (cue.verb === 'pose') {
      if (!resolvePoseTarget(hierarchy, cue.target, cue.joint)) {
        const hint = closestName(cue.joint ?? cue.target, [...jointNames, ...actorNames])
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `pose cue "${cue.id}" targets unknown joint/actor "${cue.joint ?? cue.target}"`,
          fix: hint ? `replace target/joint with "${hint}" or call reel_cast()` : 'call reel_cast() to list valid joints',
        })
      }
    } else if (cue.verb === 'pose_frame') {
      const actorName = cue.actor ?? cue.target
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
        const checkedKeys = new Set<string>()
        const allJointMaps: Array<Record<string, number>> = []
        if (cue.joints) allJointMaps.push(cue.joints)
        if (Array.isArray(cue.frames)) {
          for (const fr of cue.frames) {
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
    } else if (cue.verb === 'couple' || cue.verb === 'couple_orbit') {
      const leader = cue.actors?.[0] ?? cue.target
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
            const hint = closestName(endName, [...jointNames, ...actorNames])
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
        cue.target && cue.target !== '__scene__' ? (hierarchy.byName.get(cue.target) ?? null) : null
      if (cue.target && cue.target !== '__scene__' && !parentActor) {
        const hint = closestName(cue.target, actorNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: startT,
          message: `swap "${cue.id}" targets unknown actor "${cue.target}"`,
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
    } else if (!hierarchy.byName.has(cue.target) && !hierarchy.nodeByJointName.has(cue.target)) {
      const hint = closestName(cue.target, actorNames)
      findings.push({
        severity: 'error',
        kind: 'missing_target',
        id: cue.id,
        tS: startT,
        message: `cue "${cue.id}" targets unknown actor "${cue.target}"`,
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
    }
  }

  for (const shot of spec.shots) {
    if (shot.muted) continue
    if (typeof shot.subject === 'string' && shot.subject !== '__scene__' && !hierarchy.byName.has(shot.subject)) {
      const hint = closestName(shot.subject, actorNames)
      findings.push({
        severity: 'error',
        kind: 'missing_target',
        id: shot.id,
        tS: shot.t?.[0] ?? 0,
        message: `shot "${shot.id}" targets unknown subject "${shot.subject}"`,
        fix: hint ? `replace subject with "${hint}" or "__scene__"` : 'use "__scene__" or call reel_cast()',
      })
    }
    if (shot.t && (shot.t[1] <= shot.t[0] || shot.t[0] < 0 || shot.t[1] > durationS + 1e-3)) {
      findings.push({
        severity: 'warn',
        kind: 'timing',
        id: shot.id,
        tS: shot.t[0],
        message: `shot "${shot.id}" window [${shot.t[0]}, ${shot.t[1]}] is outside [0, ${durationS}]`,
        fix: `set t within [0, ${durationS}] with end > start`,
      })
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

  // Identify top-level actors resting on the floor at t=0 for foot-float checks
  const groundedArticulatedRoots = new Set<string>()
  for (const top of hierarchy.topActors) {
    if (top.joints.length > 0 && top.bboxMm.min[2] <= groundZ + 15) {
      groundedArticulatedRoots.add(top.path)
    }
  }

  // 2. Kinematic sampling at `hz`
  for (let s = 0; s < samples; s++) {
    const tS = samples === 1 ? 0 : (durationS * s) / (samples - 1)
    const frame = evaluateReelAt(spec, hierarchy, tS)
    const poses = [...frame.actors.values()]

    // Build leaf/mesh collider set so articulated skeletons test true limb geometry
    // (skipping hidden swap variants & giant outer-envelope parent groups when children are materialized).
    const colliders: ActorPose[] = []
    for (const p of poses) {
      if (!p.visible) continue
      const node = hierarchy.byName.get(p.name)
      if (!node) continue
      const hasMaterializedChild = node.children.some((c) => frame.actors.has(c.path))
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
        if (p.worldBboxMm.min[2] < lowestZ) lowestZ = p.worldBboxMm.min[2]
        if (isFootNodeName(node.nodeName)) {
          lowestFootZ = lowestFootZ === null ? p.worldBboxMm.min[2] : Math.min(lowestFootZ, p.worldBboxMm.min[2])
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

    // Hand-link drift checks for couple / couple_orbit cues
    for (const hl of frame.handLinks) {
      if (reportedHandDrift.has(hl.cueId)) continue
      const pFrom = frame.actors.get(hl.fromPath)
      const pTo = frame.actors.get(hl.toPath)
      if (!pFrom || !pTo) continue
      const gap = aabbDistance(pFrom.worldBboxMm, pTo.worldBboxMm)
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

      // Sightline occlusion (test top-level actors excluding subject's character)
      if (!reportedOcclusion.has(shotId)) {
        for (const top of hierarchy.topActors) {
          if (subjectRoot && top.path === subjectRoot) continue
          const p = frame.actors.get(top.path)
          if (!p) continue
          if (segmentIntersectsBox(cam.eyeMm, cam.targetMm, p.worldBboxMm)) {
            reportedOcclusion.add(shotId)
            findings.push({
              severity: 'warn',
              kind: 'camera_occlusion',
              id: shotId,
              tS: round1(tS),
              message: `shot "${shotId}" occluded by "${p.name}" at t=${round1(tS)}s`,
              fix: `patch "${shotId}" with azimuthDeg +35 or elevationDeg +15`,
            })
            break
          }
        }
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

  const errorCount = findings.filter((f) => f.severity === 'error').length
  const warnCount = findings.filter((f) => f.severity === 'warn').length
  const elapsedMs = round1(performance.now() - tStart)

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
  }
}
