/**
 * Deterministic 10 ms Continuity & Physics Linter (`reel_check`).
 *
 * Samples the reel at 10 Hz in pure Node math (zero rendering) and returns
 * concise, 1-line actionable fixes for:
 * - missing targets (actors, lights, joints)
 * - timing windows out of bounds
 * - ground clamp drops below floor
 * - new actor-vs-static / actor-vs-actor AABB collisions
 * - camera-vs-subject sightline occlusions
 * - extreme framing (<15% or >95% vertical screen coverage)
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
import { evaluateReelAt } from './kinematics.ts'

function aabbOverlap(a: BboxMm, b: BboxMm, eps = 1): boolean {
  return (
    a.max[0] > b.min[0] + eps && a.min[0] < b.max[0] - eps &&
    a.max[1] > b.min[1] + eps && a.min[1] < b.max[1] - eps &&
    a.max[2] > b.min[2] + eps && a.min[2] < b.max[2] - eps
  )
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
  const lightNames = hierarchy.lights.map((l) => l.name)
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0

  // 1. Static target & timing checks
  for (const cue of spec.cues) {
    if (cue.muted) continue
    if (cue.verb === 'light_cue') {
      if (!lightNames.includes(cue.target)) {
        const hint = closestName(cue.target, lightNames)
        findings.push({
          severity: 'error',
          kind: 'missing_target',
          id: cue.id,
          tS: cue.t?.[0] ?? 0,
          message: `light_cue "${cue.id}" targets unknown light "${cue.target}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast() to list lights` : 'call reel_cast() — scene has no punctual lights',
        })
      }
    } else if (!hierarchy.byName.has(cue.target)) {
      const hint = closestName(cue.target, actorNames)
      findings.push({
        severity: 'error',
        kind: 'missing_target',
        id: cue.id,
        tS: cue.t?.[0] ?? 0,
        message: `cue "${cue.id}" targets unknown actor "${cue.target}"`,
        fix: hint ? `replace target with "${hint}" or call reel_cast()` : 'call reel_cast() to see valid actor names',
      })
    }
    if (cue.t && (cue.t[1] <= cue.t[0] || cue.t[0] < 0 || cue.t[1] > durationS + 1e-3)) {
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

  // Baseline overlaps at rest (t=0 without motion) so we only report NEW collisions
  const restOverlaps = new Set<string>()
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)
  const topList = hierarchy.topActors
  for (let i = 0; i < topList.length; i++) {
    for (let j = i + 1; j < topList.length; j++) {
      if (aabbOverlap(topList[i]!.bboxMm, topList[j]!.bboxMm)) {
        restOverlaps.add(pairKey(topList[i]!.path, topList[j]!.path))
      }
    }
  }

  const reportedGround = new Set<string>()
  const reportedCollision = new Set<string>()
  const reportedOcclusion = new Set<string>()
  const reportedFraming = new Set<string>()

  const hasShots = spec.shots.some((s) => !s.muted)

  // 2. Kinematic sampling at `hz`
  for (let s = 0; s < samples; s++) {
    const tS = samples === 1 ? 0 : (durationS * s) / (samples - 1)
    const frame = evaluateReelAt(spec, hierarchy, tS)
    const poses = [...frame.actors.values()]

    // Ground clamp & collisions
    for (let i = 0; i < poses.length; i++) {
      const a = poses[i]!
      if (!a.moved) continue

      if (!a.groundClamped && a.worldBboxMm.min[2] < groundZ - 2 && !reportedGround.has(a.name)) {
        reportedGround.add(a.name)
        findings.push({
          severity: 'warn',
          kind: 'ground_clamp',
          id: a.name,
          tS: round1(tS),
          message: `"${a.name}" dips ${round1(groundZ - a.worldBboxMm.min[2])} mm below floor at t=${round1(tS)}s`,
          fix: `add "groundClamp": true on "${a.name}"'s move cue or raise its Z offset`,
        })
      }

      for (let j = 0; j < poses.length; j++) {
        if (i === j) continue
        const b = poses[j]!
        // Ignore ancestor/descendant sub-doll pairs
        if (a.name.startsWith(`${b.name}/`) || b.name.startsWith(`${a.name}/`)) continue
        // Ignore deliberate attach pairs
        if (a.attachedTo === b.name || b.attachedTo === a.name) continue
        const key = pairKey(a.name, b.name)
        if (restOverlaps.has(key) || reportedCollision.has(key)) continue
        if (aabbOverlap(a.worldBboxMm, b.worldBboxMm)) {
          reportedCollision.add(key)
          findings.push({
            severity: 'warn',
            kind: 'collision',
            id: a.name,
            tS: round1(tS),
            message: `"${a.name}" collides with "${b.name}" at t=${round1(tS)}s`,
            fix: `increase clearance, add arcMm lift, or shorten travel on "${a.name}"`,
          })
        }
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

      // Sightline occlusion
      if (!reportedOcclusion.has(shotId)) {
        for (const p of poses) {
          if (subjectPath && (p.name === subjectPath || p.name.startsWith(`${subjectPath}/`) || subjectPath.startsWith(`${p.name}/`))) {
            continue
          }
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
