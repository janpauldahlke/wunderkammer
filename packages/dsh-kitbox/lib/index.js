// src/host/index.ts
import { readFile as readFile2 } from "node:fs/promises";
import { homedir } from "node:os";
import { join as join3, resolve } from "node:path";

// src/core/store.ts
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join as join2 } from "node:path";

// src/core/action.ts
import { createHash } from "node:crypto";
var ACTION_SCHEMA_VERSION = "wk.action.v1";
var SLUG_RE = /^[a-z][a-z0-9_-]{0,63}$/;
var MAX_IMPORT_BYTES = 25 * 1024 * 1024;
var MAX_IMPORT_ROWS = 12e4;
var MAX_CHANNELS = 256;
function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
function roundMs(tS) {
  const v = Math.round(tS * 1e3) / 1e3;
  return v === 0 ? 0 : v;
}
function roundDeg(deg) {
  const v = Math.round(deg * 10) / 10;
  return v === 0 ? 0 : v;
}
function canonicalizeChannels(channels) {
  const out = {};
  for (const name2 of Object.keys(channels).sort()) {
    const keys = channels[name2];
    if (!Array.isArray(keys) || keys.length === 0) continue;
    const clean = [];
    for (const pair of keys) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const t = Number(pair[0]);
      const d = Number(pair[1]);
      if (!Number.isFinite(t) || !Number.isFinite(d)) continue;
      clean.push([roundMs(Math.max(0, t)), roundDeg(d)]);
    }
    clean.sort((a, b) => a[0] - b[0]);
    const deduped = [];
    for (const k of clean) {
      if (deduped.length > 0 && deduped[deduped.length - 1][0] === k[0]) {
        deduped[deduped.length - 1] = k;
      } else {
        deduped.push(k);
      }
    }
    if (deduped.length > 0) out[name2] = deduped;
  }
  return out;
}
function computeCanonicalDurationS(channels) {
  let maxT = 0;
  for (const keys of Object.values(channels)) {
    if (keys.length > 0) {
      const lastT = keys[keys.length - 1][0];
      if (lastT > maxT) maxT = lastT;
    }
  }
  return roundMs(Math.max(0.1, maxT));
}
function computeClipSeal(payload) {
  const sortedRoles = payload.roles ? Object.fromEntries(
    Object.entries(payload.roles).filter(([k, v]) => k.trim() && typeof v === "string" && v.trim()).sort(([a], [b]) => a.localeCompare(b))
  ) : void 0;
  const canonicalChannels = canonicalizeChannels(payload.channels);
  const durationS = typeof payload.durationS === "number" && Number.isFinite(payload.durationS) ? roundMs(payload.durationS) : computeCanonicalDurationS(canonicalChannels);
  const body = {
    schema: payload.schema,
    rigFamily: payload.rigFamily.trim() || "generic",
    rigFingerprint: payload.rigFingerprint ? payload.rigFingerprint.trim().toLowerCase() : null,
    durationS,
    channels: canonicalChannels,
    ...sortedRoles && Object.keys(sortedRoles).length > 0 ? { roles: sortedRoles } : {}
  };
  return sha256Hex(JSON.stringify(body));
}
function verifyClipSeal(clip) {
  const canonicalChannels = canonicalizeChannels(clip.channels);
  const canonicalDurationS = computeCanonicalDurationS(canonicalChannels);
  const expected = computeClipSeal({
    schema: clip.schema,
    rigFamily: clip.rigFamily,
    rigFingerprint: clip.rigFingerprint,
    durationS: canonicalDurationS,
    channels: canonicalChannels,
    roles: clip.roles
  });
  const actual = typeof clip.clipSha256 === "string" ? clip.clipSha256.trim().toLowerCase() : "";
  const durationOk = typeof clip.durationS === "number" && Number.isFinite(clip.durationS) && Math.abs(roundMs(clip.durationS) - canonicalDurationS) <= 1e-3;
  return { ok: durationOk && expected === actual, expected, actual };
}
function summarizeActionClip(clip) {
  const channelNames = Object.keys(clip.channels).sort();
  return {
    slug: clip.slug,
    schema: clip.schema,
    rigFamily: clip.rigFamily,
    rigFingerprint: clip.rigFingerprint,
    sourceSha256: clip.sourceSha256,
    clipSha256: clip.clipSha256,
    durationS: clip.durationS,
    sampleHz: clip.sampleHz,
    channelCount: channelNames.length,
    keyframeCount: clip.keyframeCount,
    channelNames,
    ...clip.segments && clip.segments.length > 0 ? { segments: clip.segments } : {},
    tags: clip.tags,
    ...clip.notes ? { notes: clip.notes } : {},
    createdAt: clip.createdAt,
    updatedAt: clip.updatedAt
  };
}
function clampIsolatedSpikes(keys, maxSpikeDeg) {
  if (keys.length < 3 || maxSpikeDeg <= 0) return { keys, clamped: 0 };
  const out = keys.map((k) => [k[0], k[1]]);
  let clamped = 0;
  for (let i = 1; i < out.length - 1; i++) {
    const prev = out[i - 1][1];
    const cur = out[i][1];
    const next = out[i + 1][1];
    const dPrev = Math.abs(cur - prev);
    const dNext = Math.abs(cur - next);
    const dNeighbors = Math.abs(next - prev);
    if (dPrev > maxSpikeDeg && dNext > maxSpikeDeg && dNeighbors < maxSpikeDeg * 0.65) {
      out[i][1] = roundDeg((prev + next) / 2);
      clamped++;
    }
  }
  return { keys: out, clamped };
}
function decimateChannelRdp(keys, epsilonDeg) {
  if (keys.length <= 2 || epsilonDeg <= 0) return keys;
  const keep = new Uint8Array(keys.length);
  keep[0] = 1;
  keep[keys.length - 1] = 1;
  const stack = [[0, keys.length - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop();
    if (hi - lo <= 1) continue;
    const t0 = keys[lo][0];
    const v0 = keys[lo][1];
    const t1 = keys[hi][0];
    const v1 = keys[hi][1];
    const dt = Math.max(1e-9, t1 - t0);
    let maxErr = -1;
    let maxIdx = -1;
    for (let i = lo + 1; i < hi; i++) {
      const u = (keys[i][0] - t0) / dt;
      const interp = v0 + (v1 - v0) * u;
      const err = Math.abs(keys[i][1] - interp);
      if (err > maxErr) {
        maxErr = err;
        maxIdx = i;
      }
    }
    if (maxErr > epsilonDeg && maxIdx > lo && maxIdx < hi) {
      keep[maxIdx] = 1;
      stack.push([lo, maxIdx], [maxIdx, hi]);
    }
  }
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    if (keep[i]) out.push(keys[i]);
  }
  if (out.length === 2 && Math.abs(out[0][1] - out[1][1]) <= 0.05) {
    return [out[0], out[1]];
  }
  return out;
}
function parseCsvTrack(raw, fallbackFps) {
  const lines = raw.split(/\r?\n/);
  let headerLine = "";
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    headerLine = trimmed;
    headerIdx = i;
    break;
  }
  if (!headerLine || headerIdx < 0) {
    return { ok: false, error: "CSV payload has no header row" };
  }
  const sep = headerLine.includes(";") && !headerLine.includes(",") ? ";" : headerLine.includes("	") && !headerLine.includes(",") ? "	" : ",";
  const cols = headerLine.split(sep).map((c) => c.trim().replace(/^["']|["']$/g, ""));
  const timeIdx = cols.findIndex((c) => /^(t|t_s|time|time_s|sec|seconds|timestamp|frame|frame_idx)$/i.test(c));
  if (timeIdx < 0) {
    return {
      ok: false,
      error: `CSV header missing time column (expected t, time, time_s, seconds, or frame; got: ${cols.slice(0, 8).join(", ")})`
    };
  }
  const isFrameCol = /^frame(_idx)?$/i.test(cols[timeIdx]);
  const jointCols = [];
  const seenCols = /* @__PURE__ */ new Set();
  for (let i = 0; i < cols.length; i++) {
    if (i === timeIdx) continue;
    const name2 = cols[i];
    if (!name2 || /^(confidence|conf|score|visibility|vis|label|segment|notes?)$/i.test(name2)) continue;
    if (seenCols.has(name2)) {
      return { ok: false, error: `CSV header contains duplicate joint column "${name2}"` };
    }
    seenCols.add(name2);
    jointCols.push({ idx: i, name: name2 });
  }
  if (jointCols.length === 0) {
    return { ok: false, error: "CSV header contains no joint angle columns" };
  }
  if (jointCols.length > MAX_CHANNELS) {
    return { ok: false, error: `CSV has ${jointCols.length} joint columns (max ${MAX_CHANNELS})` };
  }
  const channels = {};
  for (const jc of jointCols) channels[jc.name] = [];
  const warnings = [];
  let rawRows = 0;
  let badCells = 0;
  const times = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    rawRows++;
    if (rawRows > MAX_IMPORT_ROWS) {
      return { ok: false, error: `CSV exceeds max ${MAX_IMPORT_ROWS} rows \u2014 downsample or split the clip first` };
    }
    const cells = trimmed.split(sep);
    const rawTStr = (cells[timeIdx] ?? "").trim();
    if (!rawTStr) {
      return { ok: false, error: `CSV row ${i + 1} has blank timestamp` };
    }
    const rawT = Number(rawTStr);
    if (!Number.isFinite(rawT)) {
      return { ok: false, error: `CSV row ${i + 1} has non-finite timestamp ${JSON.stringify(rawTStr)}` };
    }
    const tS = isFrameCol ? rawT / Math.max(1, fallbackFps) : rawT;
    if (tS < 0) {
      return { ok: false, error: `CSV row ${i + 1} has negative timestamp ${rawTStr}` };
    }
    times.push(tS);
    for (const jc of jointCols) {
      const rawV = (cells[jc.idx] ?? "").trim();
      if (!rawV) continue;
      const v = Number(rawV);
      if (!Number.isFinite(v)) {
        badCells++;
        continue;
      }
      channels[jc.name].push([tS, v]);
    }
  }
  if (rawRows === 0 || times.length === 0) {
    return { ok: false, error: "CSV contains no valid numeric pose rows" };
  }
  if (badCells > 0) {
    warnings.push(`Skipped ${badCells} non-numeric/NaN CSV cell(s) cleanly`);
  }
  let sampleHz = null;
  if (times.length >= 2) {
    const dt = (times[times.length - 1] - times[0]) / (times.length - 1);
    if (dt > 1e-4) sampleHz = Math.round(1 / dt * 10) / 10;
  }
  return {
    ok: true,
    track: { format: "csv", channels, rawRows, sampleHz, warnings }
  };
}
function parseJsonTrack(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, error: `invalid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "JSON motion track must be an object or array of frames" };
  }
  const obj = parsed;
  if (obj.schema === ACTION_SCHEMA_VERSION && obj.channels && typeof obj.channels === "object") {
    const rawCh = obj.channels;
    const channels2 = {};
    let rawRows = 0;
    for (const [k, v] of Object.entries(rawCh)) {
      if (!Array.isArray(v)) continue;
      const keys = [];
      for (const pair of v) {
        if (Array.isArray(pair) && pair.length >= 2) {
          const t = Number(pair[0]);
          const d = Number(pair[1]);
          if (Number.isFinite(t) && Number.isFinite(d)) keys.push([t, d]);
        }
      }
      if (keys.length > 0) {
        channels2[k] = keys;
        rawRows = Math.max(rawRows, keys.length);
      }
    }
    if (Object.keys(channels2).length === 0) {
      return { ok: false, error: "wk.action.v1 envelope has no valid numeric channels" };
    }
    const warnings2 = [];
    if (typeof obj.clipSha256 === "string" && obj.clipSha256.trim()) {
      const check = verifyClipSeal(obj);
      if (!check.ok) {
        warnings2.push(`Incoming wk.action.v1 clipSha256 mismatch (re-sealing normalized clip)`);
      }
    }
    return {
      ok: true,
      track: {
        format: "wk.action.v1",
        channels: channels2,
        rawRows,
        sampleHz: typeof obj.sampleHz === "number" && Number.isFinite(obj.sampleHz) ? obj.sampleHz : null,
        rigFamily: typeof obj.rigFamily === "string" ? obj.rigFamily : void 0,
        rigFingerprint: typeof obj.rigFingerprint === "string" ? obj.rigFingerprint : null,
        roles: obj.roles && typeof obj.roles === "object" ? obj.roles : void 0,
        segments: Array.isArray(obj.segments) ? obj.segments : void 0,
        warnings: warnings2
      }
    };
  }
  let frameList = null;
  if (Array.isArray(parsed)) {
    frameList = parsed;
  } else if (Array.isArray(obj.frames)) {
    frameList = obj.frames;
  } else if (Array.isArray(obj.cues)) {
    const firstWithFrames = obj.cues.find((c) => Array.isArray(c?.frames));
    if (firstWithFrames && Array.isArray(firstWithFrames.frames)) {
      frameList = firstWithFrames.frames;
    }
  }
  if (!frameList || frameList.length === 0) {
    return {
      ok: false,
      error: "Unrecognized JSON motion format (expected wk.action.v1 {schema, channels}, {frames: [{t, joints}]}, or {cues: [{frames}]})"
    };
  }
  if (frameList.length > MAX_IMPORT_ROWS) {
    return { ok: false, error: `JSON track has ${frameList.length} frames (max ${MAX_IMPORT_ROWS})` };
  }
  const channels = {};
  const warnings = [];
  const times = [];
  let skippedFrames = 0;
  for (const item of frameList) {
    if (!item || typeof item !== "object") {
      skippedFrames++;
      continue;
    }
    const f = item;
    const t = Number(f.t ?? f.time ?? f.time_s);
    const joints = f.joints && typeof f.joints === "object" ? f.joints : null;
    if (!Number.isFinite(t) || t < 0 || !joints) {
      skippedFrames++;
      continue;
    }
    times.push(t);
    for (const [jName, rawVal] of Object.entries(joints)) {
      const deg = Number(rawVal);
      if (!Number.isFinite(deg)) continue;
      if (!channels[jName]) channels[jName] = [];
      channels[jName].push([t, deg]);
    }
  }
  if (Object.keys(channels).length === 0) {
    return { ok: false, error: "pose_frame JSON contained no valid numeric joint keyframes" };
  }
  if (skippedFrames > 0) warnings.push(`Skipped ${skippedFrames} malformed frame(s)`);
  let sampleHz = null;
  if (times.length >= 2) {
    const dt = (times[times.length - 1] - times[0]) / (times.length - 1);
    if (dt > 1e-4) sampleHz = Math.round(1 / dt * 10) / 10;
  }
  return {
    ok: true,
    track: {
      format: "pose_frame",
      channels,
      rawRows: frameList.length,
      sampleHz,
      warnings
    }
  };
}
function importMotionTrack(input) {
  const warnings = [];
  const errors = [];
  try {
    const rawSlug = String(input.slug ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+/, "");
    if (!SLUG_RE.test(rawSlug)) {
      return {
        ok: false,
        stage: "parse",
        warnings,
        errors: [`invalid action slug ${JSON.stringify(input.slug)} (must match [a-z][a-z0-9_-]{0,63})`]
      };
    }
    if (typeof input.data !== "string" || input.data.trim().length === 0) {
      return { ok: false, stage: "parse", warnings, errors: ["empty motion data payload"] };
    }
    const byteLen = Buffer.byteLength(input.data, "utf8");
    if (byteLen > MAX_IMPORT_BYTES) {
      return {
        ok: false,
        stage: "parse",
        warnings,
        errors: [`motion payload (${Math.round(byteLen / 1024)} KB) exceeds ${MAX_IMPORT_BYTES / (1024 * 1024)} MB safety cap`]
      };
    }
    const sourceSha256 = sha256Hex(input.data);
    const trimmed = input.data.trimStart();
    const fmt = input.format === "csv" || input.format === "json" ? input.format : trimmed.startsWith("{") || trimmed.startsWith("[") ? "json" : "csv";
    const parsed = fmt === "json" ? parseJsonTrack(input.data) : parseCsvTrack(input.data, input.fps ?? 10);
    if (!parsed.ok) {
      return { ok: false, stage: "parse", warnings, errors: [parsed.error] };
    }
    const track = parsed.track;
    warnings.push(...track.warnings);
    const jointMap = input.jointMap ?? {};
    const allowSet = Array.isArray(input.allowedJoints) && input.allowedJoints.length > 0 ? new Set(input.allowedJoints) : null;
    const boundChannels = {};
    const droppedChannels = [];
    for (const [srcName, keys] of Object.entries(track.channels)) {
      const dstName = (jointMap[srcName] ?? srcName).trim();
      if (!dstName) continue;
      if (allowSet && !allowSet.has(dstName)) {
        droppedChannels.push(srcName);
        continue;
      }
      if (dstName in boundChannels) {
        return {
          ok: false,
          stage: "rig_bind",
          warnings,
          errors: [`duplicate destination joint "${dstName}" (mapped from "${srcName}")`]
        };
      }
      boundChannels[dstName] = keys;
    }
    if (Object.keys(boundChannels).length === 0) {
      return {
        ok: false,
        stage: "rig_bind",
        warnings,
        errors: [
          allowSet ? `0 of ${Object.keys(track.channels).length} channels matched target rig joints` : "no joint channels survived binding"
        ]
      };
    }
    if (droppedChannels.length > 0) {
      warnings.push(`Dropped ${droppedChannels.length} unmapped channel(s): ${droppedChannels.slice(0, 8).join(", ")}`);
    }
    const normalized = canonicalizeChannels(boundChannels);
    if (Object.keys(normalized).length === 0 || Object.values(normalized).some((ks) => ks.length === 0)) {
      return {
        ok: false,
        stage: "parse",
        warnings,
        errors: ["no valid numeric keyframes survived normalization"]
      };
    }
    let rawMinT = Infinity;
    let rawMaxT = 0;
    let rawKeys = 0;
    for (const keys of Object.values(normalized)) {
      rawKeys += keys.length;
      if (keys.length > 0) {
        rawMinT = Math.min(rawMinT, keys[0][0]);
        rawMaxT = Math.max(rawMaxT, keys[keys.length - 1][0]);
      }
    }
    if (!Number.isFinite(rawMinT)) rawMinT = 0;
    const rawDurationS = roundMs(Math.max(0, rawMaxT - rawMinT));
    const maxSpikeDeg = input.maxSpikeDeg === void 0 ? 45 : Math.max(0, input.maxSpikeDeg);
    let spikesClamped = 0;
    const despiked = {};
    for (const [jName, keys] of Object.entries(normalized)) {
      const res = clampIsolatedSpikes(keys, maxSpikeDeg);
      despiked[jName] = res.keys;
      spikesClamped += res.clamped;
    }
    if (spikesClamped > 0) {
      warnings.push(`Smoothed ${spikesClamped} isolated single-frame spike(s) (>${maxSpikeDeg}\xB0)`);
    }
    const trimIdle = input.trimIdle !== false;
    const idleEpsDeg = Math.max(0, input.idleEpsDeg ?? 0.5);
    let activeStartT = rawMinT;
    let activeEndT = rawMaxT;
    if (trimIdle && rawMaxT > rawMinT) {
      let firstBracketT = Infinity;
      let lastBracketT = -Infinity;
      for (const keys of Object.values(despiked)) {
        if (keys.length < 2) continue;
        const startBase = keys[0][1];
        const endBase = keys[keys.length - 1][1];
        let firstActiveIdx = -1;
        for (let i = 1; i < keys.length; i++) {
          if (Math.abs(keys[i][1] - startBase) > idleEpsDeg) {
            firstActiveIdx = i;
            break;
          }
        }
        let lastActiveIdx = -1;
        for (let i = keys.length - 2; i >= 0; i--) {
          if (Math.abs(keys[i][1] - endBase) > idleEpsDeg) {
            lastActiveIdx = i;
            break;
          }
        }
        if (firstActiveIdx >= 0) {
          const bracketStartIdx = Math.max(0, firstActiveIdx - 1);
          const tStart = keys[bracketStartIdx][0];
          if (tStart < firstBracketT) firstBracketT = tStart;
        }
        if (lastActiveIdx >= 0) {
          const bracketEndIdx = Math.min(keys.length - 1, lastActiveIdx + 1);
          const tEnd = keys[bracketEndIdx][0];
          if (tEnd > lastBracketT) lastBracketT = tEnd;
        }
      }
      if (Number.isFinite(firstBracketT) && Number.isFinite(lastBracketT) && lastBracketT > firstBracketT) {
        activeStartT = firstBracketT;
        activeEndT = lastBracketT;
      }
    }
    const trimmedLeadingS = roundMs(Math.max(0, activeStartT - rawMinT));
    const trimmedTrailingS = roundMs(Math.max(0, rawMaxT - activeEndT));
    const sampleChannelLinear = (keys, tQuery) => {
      if (keys.length === 0) return 0;
      if (tQuery <= keys[0][0]) return keys[0][1];
      if (tQuery >= keys[keys.length - 1][0]) return keys[keys.length - 1][1];
      for (let i = 0; i < keys.length - 1; i++) {
        const k0 = keys[i];
        const k1 = keys[i + 1];
        if (tQuery >= k0[0] && tQuery <= k1[0]) {
          const dt = Math.max(1e-9, k1[0] - k0[0]);
          const u = (tQuery - k0[0]) / dt;
          return roundDeg(k0[1] + (k1[1] - k0[1]) * u);
        }
      }
      return keys[keys.length - 1][1];
    };
    const epsilonDeg = input.epsilonDeg === void 0 ? 1 : Math.max(0, input.epsilonDeg);
    const finalChannels = {};
    let keptKeys = 0;
    for (const [jName, keys] of Object.entries(despiked)) {
      const sliced = [];
      for (const [t, v] of keys) {
        if (t < activeStartT - 1e-6 || t > activeEndT + 1e-6) continue;
        sliced.push([roundMs(Math.max(0, t - activeStartT)), roundDeg(v)]);
      }
      if (keys.length > 0 && (sliced.length === 0 || sliced[0][0] > 1e-4) && keys[0][0] < activeStartT - 1e-6) {
        sliced.unshift([0, sampleChannelLinear(keys, activeStartT)]);
      }
      const trimmedSpan = roundMs(Math.max(0, activeEndT - activeStartT));
      if (keys.length > 0 && trimmedSpan > 1e-4 && (sliced.length === 0 || sliced[sliced.length - 1][0] < trimmedSpan - 1e-4) && keys[keys.length - 1][0] > activeEndT + 1e-6) {
        sliced.push([trimmedSpan, sampleChannelLinear(keys, activeEndT)]);
      }
      if (sliced.length === 0 && keys.length > 0) {
        sliced.push([0, keys[0][1]]);
      }
      const decimated = decimateChannelRdp(sliced, epsilonDeg);
      if (decimated.length > 0) {
        finalChannels[jName] = decimated;
        keptKeys += decimated.length;
      }
    }
    const canonicalFinal = canonicalizeChannels(finalChannels);
    if (Object.keys(canonicalFinal).length === 0 || Object.values(canonicalFinal).some((ks) => ks.length === 0)) {
      return {
        ok: false,
        stage: "filter",
        warnings,
        errors: ["no valid numeric keyframes survived filtering"]
      };
    }
    const durationS = computeCanonicalDurationS(canonicalFinal);
    const rigFamily = (input.rigFamily ?? track.rigFamily ?? "generic").trim() || "generic";
    const rigFingerprint = input.rigFingerprint !== void 0 ? input.rigFingerprint ? input.rigFingerprint.trim().toLowerCase() : null : track.rigFingerprint ?? null;
    const roles = input.roles ?? track.roles;
    const rawSegments = (input.segments ?? track.segments)?.filter(
      (s) => s && typeof s.label === "string" && s.label.trim() && Number.isFinite(s.startS) && Number.isFinite(s.endS)
    );
    const segments = rawSegments?.map((s) => {
      const shiftedStart = roundMs(s.startS - activeStartT);
      const shiftedEnd = roundMs(s.endS - activeStartT);
      const startS = Math.max(0, Math.min(durationS, shiftedStart));
      const endS = Math.max(0, Math.min(durationS, shiftedEnd));
      return { label: s.label.trim(), startS, endS, isMarker: s.startS === s.endS && shiftedStart >= 0 && shiftedStart <= durationS };
    }).filter((s) => s.endS > s.startS || s.isMarker).map(({ label, startS, endS }) => ({ label, startS, endS }));
    const clipSha256 = computeClipSeal({
      schema: ACTION_SCHEMA_VERSION,
      rigFamily,
      rigFingerprint,
      durationS,
      channels: canonicalFinal,
      roles
    });
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const clip = {
      schema: ACTION_SCHEMA_VERSION,
      slug: rawSlug,
      rigFamily,
      rigFingerprint,
      sourceSha256,
      clipSha256,
      durationS,
      sampleHz: track.sampleHz,
      channelCount: Object.keys(canonicalFinal).length,
      keyframeCount: keptKeys,
      channels: canonicalFinal,
      ...roles && Object.keys(roles).length > 0 ? { roles } : {},
      ...segments && segments.length > 0 ? { segments } : {},
      tags: (input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
      ...input.notes?.trim() ? { notes: input.notes.trim() } : {},
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const compressionPct = rawKeys > 0 ? Math.max(0, Math.round((1 - keptKeys / rawKeys) * 100)) : 0;
    return {
      ok: true,
      stage: "seal",
      clip,
      summary: summarizeActionClip(clip),
      stats: {
        format: track.format,
        rawRows: track.rawRows,
        rawDurationS,
        trimmedLeadingS,
        trimmedTrailingS,
        spikesClamped,
        rawKeys,
        keptKeys,
        compressionPct,
        mappedChannels: clip.channelCount,
        droppedChannels
      },
      warnings,
      errors
    };
  } catch (err) {
    return {
      ok: false,
      stage: "parse",
      warnings,
      errors: [err instanceof Error ? err.message : String(err)]
    };
  }
}

// src/core/patterns.ts
var BUILTIN_AT = "2026-12-19T00:00:00.000Z";
function makePattern(slug, entryDef, defs, tags, notes, source) {
  const clean = source.trimEnd() + "\n";
  return {
    meta: {
      slug,
      entryDef,
      defs,
      tags: ["pattern", ...tags],
      notes,
      chars: clean.length,
      updatedAt: BUILTIN_AT
    },
    source: clean
  };
}
var BUILTIN_PATTERNS = [
  makePattern(
    "pattern_terrain_ridged",
    "scene",
    ["scene", "terrain_patch"],
    ["terrain", "landscape", "starter"],
    "Multi-octave ridged Perlin terrain with slope/elevation vertex colors and flat center apron.",
    `import sand3d as s3d
import numpy as np

def scene():
    return s3d.group("ridged_terrain_scene", terrain_patch())

def terrain_patch():
    base = s3d.box("terrain_slab", 20_000, 20_000, 1_200)
    def height(x, y, z):
        r = np.hypot(x, y)
        apron = np.clip((r - 3_500.0) / 3_000.0, 0.0, 1.0)
        n1 = 1.0 - np.abs(s3d.noise(x / 7_500.0, y / 7_500.0, 0.0, seed=11))
        n2 = 1.0 - np.abs(s3d.noise(x / 2_800.0, y / 2_800.0, 0.0, seed=29))
        warp = 0.12 * np.sin(x / 4_000.0 + 0.7 * np.cos(y / 3_500.0))
        h = (n1 * 0.75 + n2 * 0.25 + warp) * apron
        return np.clip(h * 2.0 - 1.0, -1.0, 1.0)
    s3d.displace(base, amount=2_600, size=2_000, noise=height, direction="+Z", faces="top", step=750)
    def tint(x, y, z, n):
        zn = np.clip((z - 1_200.0) / 2_600.0, 0.0, 1.0)
        slope = 1.0 - np.clip(n[2], 0.0, 1.0)
        r = np.clip(0.24 + 0.34 * slope + 0.32 * np.maximum(0.0, zn - 0.68), 0.0, 1.0)
        g = np.clip(0.36 - 0.12 * slope + 0.36 * np.maximum(0.0, zn - 0.68), 0.0, 1.0)
        b = np.clip(0.20 + 0.16 * slope + 0.42 * np.maximum(0.0, zn - 0.68), 0.0, 1.0)
        return np.stack([r, g, b], axis=-1) if np.ndim(x) else (float(r), float(g), float(b))
    s3d.material(base, "rock", color=tint, roughness=0.88)
    return s3d.group("terrain_group", base)
`
  ),
  makePattern(
    "pattern_water_surface",
    "scene",
    ["scene", "water_sheet"],
    ["water", "sea", "starter"],
    "Directional s3d.waves (3-arg x,y,z) water surface with IOR/transmission and coastal depth tint.",
    `import sand3d as s3d
import numpy as np

def scene():
    return s3d.group("water_scene", water_sheet())

def water_sheet():
    sheet = s3d.box("water_surface", 16_000, 16_000, 600)
    w1 = s3d.waves(wavelength=3_600, direction=25, sharpness=0.35, spread=18, seed=3)
    w2 = s3d.waves(wavelength=1_400, direction=-40, sharpness=0.20, spread=25, seed=7)
    def swell(x, y, z):
        return np.clip(0.7 * w1(x, y, z) + 0.3 * w2(x, y, z), -1.0, 1.0)
    s3d.displace(sheet, amount=140, size=1_200, noise=swell, direction="+Z", faces="top", step=500)
    s3d.material(
        sheet,
        "water",
        color="#1b5e7a",
        roughness=0.08,
        opacity=0.86,
        transmission=0.72,
        ior=1.333,
        absorb="#0f3d52",
        absorb_distance=2_000,
    )
    return s3d.group("water_group", sheet)
`
  ),
  makePattern(
    "pattern_russian_doll_building",
    "scene",
    ["scene", "plinth_base", "wall_shell", "gable_roof"],
    ["architecture", "building", "russian-doll", "starter"],
    "Russian-Doll architectural building: single scale constant S, symmetric mullions, local-origin sub-dolls.",
    `import sand3d as s3d

S = 1.0

def scene():
    base = plinth_base()
    walls = s3d.at(wall_shell(), z=int(300 * S))
    roof = s3d.at(gable_roof(), z=int(3_100 * S))
    return s3d.group("russian_doll_building", base, walls, roof)

def plinth_base():
    step = s3d.box("stone_plinth", int(4_800 * S), int(3_600 * S), int(300 * S))
    s3d.material(step, "concrete", color="#8c8a84")
    return s3d.group("plinth_group", step)

def wall_shell():
    body = s3d.box("main_walls", int(4_400 * S), int(3_200 * S), int(2_800 * S))
    s3d.material(body, "ceramic", color="#dfd6c5", roughness=0.85)
    trim = []
    for sx in (-1_300, 0, 1_300):
        win = s3d.at(s3d.box(f"window_frame_{sx}", int(620 * S), int(120 * S), int(980 * S)), x=int(sx * S), y=int(-1_600 * S), z=int(1_100 * S))
        s3d.material(win, "walnut", color="#4e3524")
        trim.append(win)
    return s3d.group("wall_group", body, *trim)

def gable_roof():
    roof = s3d.wedge("gable_cap", int(4_900 * S), int(3_700 * S), int(1_400 * S), top=int(240 * S))
    s3d.material(roof, "copper", color="#4a6e63", roughness=0.55)
    return s3d.group("roof_group", roof)
`
  ),
  makePattern(
    "pattern_fk_figure_rig",
    "scene",
    ["scene", "build_arm"],
    ["character", "rig", "joints", "starter"],
    "Place-first-then-joint FK rig using s3d.local() frames and fresh mirrored limbs (never copy() jointed parts).",
    `import sand3d as s3d

def scene():
    torso = s3d.cylinder("torso", 260, 440)
    s3d.material(torso, "oak", color="#b88d5c")
    head = s3d.at(s3d.sphere("head", 190), z=460)
    s3d.material(head, "oak", color="#c69d6d")
    left_arm = build_arm("L", -1, torso)
    right_arm = build_arm("R", 1, torso)
    return s3d.group("fk_figure_rig", torso, head, left_arm, right_arm)

def build_arm(side, sign, torso):
    sx = sign * 165
    upper = s3d.at(s3d.cylinder(f"upper_arm_{side}", 72, 240), x=sx, z=190)
    s3d.material(upper, "walnut", color="#6f4e37")
    fore = s3d.at(s3d.cylinder(f"forearm_{side}", 60, 220), x=sx, z=-30)
    s3d.material(fore, "oak", color="#b88d5c")
    arm_grp = s3d.group(f"arm_{side}", upper, fore)
    s3d.joint(f"shoulder_{side}", arm_grp, on=s3d.local(torso, x=sx, z=410), kind="revolute", axis="+X", range=(-120, 120))
    s3d.joint(f"elbow_{side}", fore, on=s3d.local(upper, z=10), kind="revolute", axis="+X", range=(-135, 10))
    return arm_grp
`
  )
];
var BUILTIN_PATTERN_MAP = new Map(
  BUILTIN_PATTERNS.map((p) => [p.meta.slug, p])
);

// src/core/vault-db.ts
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
var KitboxVaultDb = class {
  dbPath;
  rootDir;
  db = null;
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.dbPath = join(rootDir, "vault.db");
  }
  open() {
    if (this.db) return this.db;
    mkdirSync(this.rootDir, { recursive: true });
    const db = new DatabaseSync(this.dbPath);
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS vault_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assets (
        slug TEXT PRIMARY KEY,
        entry_def TEXT NOT NULL,
        defs_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        notes TEXT,
        bbox_json TEXT,
        chars INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS actions (
        slug TEXT PRIMARY KEY,
        schema_version TEXT NOT NULL,
        rig_family TEXT NOT NULL,
        rig_fingerprint TEXT,
        source_sha256 TEXT NOT NULL,
        clip_sha256 TEXT NOT NULL,
        duration_s REAL NOT NULL,
        sample_hz REAL,
        channel_count INTEGER NOT NULL,
        keyframe_count INTEGER NOT NULL,
        tags_json TEXT NOT NULL,
        notes TEXT,
        segments_json TEXT,
        channels_json TEXT NOT NULL,
        roles_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_actions_rig_family ON actions(rig_family);
      CREATE INDEX IF NOT EXISTS idx_actions_rig_fp ON actions(rig_fingerprint);
      CREATE INDEX IF NOT EXISTS idx_actions_clip_sha ON actions(clip_sha256);

      CREATE TABLE IF NOT EXISTS action_versions (
        clip_sha256 TEXT PRIMARY KEY,
        slug TEXT NOT NULL,
        rig_family TEXT NOT NULL,
        rig_fingerprint TEXT,
        envelope_json TEXT NOT NULL,
        sealed_at TEXT NOT NULL
      );
    `);
    this.db = db;
    this.migrateLegacyIndexIfNeeded(db);
    return db;
  }
  migrateLegacyIndexIfNeeded(db) {
    const fast = db.prepare("SELECT value FROM vault_meta WHERE key = 'legacy_migrated'").get();
    if (fast?.value === "1") return;
    const legacyPath = join(this.rootDir, "index.json");
    db.exec("BEGIN IMMEDIATE");
    try {
      const inTx = db.prepare("SELECT value FROM vault_meta WHERE key = 'legacy_migrated'").get();
      if (inTx?.value === "1") {
        db.exec("COMMIT");
        return;
      }
      if (existsSync(legacyPath)) {
        try {
          const raw = readFileSync(legacyPath, "utf8");
          const parsed = JSON.parse(raw);
          if (parsed && parsed.assets && typeof parsed.assets === "object") {
            const stmt = db.prepare(`
              INSERT OR IGNORE INTO assets (slug, entry_def, defs_json, tags_json, notes, bbox_json, chars, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const a of Object.values(parsed.assets)) {
              if (!a || typeof a.slug !== "string") continue;
              stmt.run(
                a.slug,
                a.entryDef ?? "scene",
                JSON.stringify(a.defs ?? []),
                JSON.stringify(a.tags ?? []),
                a.notes ?? null,
                a.bboxMm ? JSON.stringify(a.bboxMm) : null,
                Number(a.chars ?? 0),
                a.updatedAt ?? (/* @__PURE__ */ new Date()).toISOString()
              );
            }
          }
        } catch {
        }
      }
      db.prepare("INSERT OR REPLACE INTO vault_meta (key, value) VALUES ('legacy_migrated', '1')").run();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch {
      }
      this.db = null;
    }
  }
  rowToAsset(r) {
    const bboxRaw = typeof r.bbox_json === "string" && r.bbox_json ? JSON.parse(r.bbox_json) : void 0;
    return {
      slug: String(r.slug),
      entryDef: String(r.entry_def),
      defs: JSON.parse(String(r.defs_json || "[]")),
      tags: JSON.parse(String(r.tags_json || "[]")),
      ...typeof r.notes === "string" && r.notes ? { notes: r.notes } : {},
      ...bboxRaw ? { bboxMm: bboxRaw } : {},
      chars: Number(r.chars ?? 0),
      updatedAt: String(r.updated_at)
    };
  }
  rowToAction(r) {
    const roles = typeof r.roles_json === "string" && r.roles_json ? JSON.parse(r.roles_json) : void 0;
    const segments = typeof r.segments_json === "string" && r.segments_json ? JSON.parse(r.segments_json) : void 0;
    return {
      schema: ACTION_SCHEMA_VERSION,
      slug: String(r.slug),
      rigFamily: String(r.rig_family),
      rigFingerprint: typeof r.rig_fingerprint === "string" && r.rig_fingerprint ? r.rig_fingerprint : null,
      sourceSha256: String(r.source_sha256),
      clipSha256: String(r.clip_sha256),
      durationS: Number(r.duration_s),
      sampleHz: typeof r.sample_hz === "number" ? r.sample_hz : null,
      channelCount: Number(r.channel_count),
      keyframeCount: Number(r.keyframe_count),
      channels: JSON.parse(String(r.channels_json || "{}")),
      ...roles ? { roles } : {},
      ...segments ? { segments } : {},
      tags: JSON.parse(String(r.tags_json || "[]")),
      ...typeof r.notes === "string" && r.notes ? { notes: r.notes } : {},
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at)
    };
  }
  // ------------------------------------------------------------------ Assets
  upsertAsset(meta) {
    const db = this.open();
    db.prepare(`
      INSERT OR REPLACE INTO assets (slug, entry_def, defs_json, tags_json, notes, bbox_json, chars, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      meta.slug,
      meta.entryDef,
      JSON.stringify(meta.defs),
      JSON.stringify(meta.tags),
      meta.notes ?? null,
      meta.bboxMm ? JSON.stringify(meta.bboxMm) : null,
      meta.chars,
      meta.updatedAt
    );
  }
  getAsset(slug) {
    const db = this.open();
    const row = db.prepare("SELECT * FROM assets WHERE slug = ?").get(slug);
    return row ? this.rowToAsset(row) : null;
  }
  listAssets() {
    const db = this.open();
    const rows = db.prepare("SELECT * FROM assets ORDER BY slug ASC").all();
    return rows.map((r) => this.rowToAsset(r));
  }
  deleteAsset(slug) {
    const db = this.open();
    const res = db.prepare("DELETE FROM assets WHERE slug = ?").run(slug);
    return Number(res.changes ?? 0) > 0;
  }
  // ----------------------------------------------------------------- Actions
  saveAction(clip) {
    const check = verifyClipSeal(clip);
    if (!check.ok) {
      throw new Error(`kitbox vault: refusing to save unsealed action "${clip.slug}" (expected ${check.expected}, got ${check.actual})`);
    }
    const db = this.open();
    const existing = db.prepare("SELECT created_at FROM actions WHERE slug = ?").get(clip.slug);
    const createdAt = existing?.created_at ?? clip.createdAt;
    const stamped = { ...clip, createdAt };
    db.exec("BEGIN");
    try {
      db.prepare(`
        INSERT OR REPLACE INTO actions (
          slug, schema_version, rig_family, rig_fingerprint, source_sha256, clip_sha256,
          duration_s, sample_hz, channel_count, keyframe_count, tags_json, notes,
          segments_json, channels_json, roles_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        stamped.slug,
        stamped.schema,
        stamped.rigFamily,
        stamped.rigFingerprint ?? null,
        stamped.sourceSha256,
        stamped.clipSha256,
        stamped.durationS,
        stamped.sampleHz ?? null,
        stamped.channelCount,
        stamped.keyframeCount,
        JSON.stringify(stamped.tags),
        stamped.notes ?? null,
        stamped.segments ? JSON.stringify(stamped.segments) : null,
        JSON.stringify(stamped.channels),
        stamped.roles ? JSON.stringify(stamped.roles) : null,
        stamped.createdAt,
        stamped.updatedAt
      );
      db.prepare(`
        INSERT OR IGNORE INTO action_versions (clip_sha256, slug, rig_family, rig_fingerprint, envelope_json, sealed_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        stamped.clipSha256,
        stamped.slug,
        stamped.rigFamily,
        stamped.rigFingerprint ?? null,
        JSON.stringify(stamped),
        stamped.updatedAt
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return summarizeActionClip(stamped);
  }
  /** Fetch a sealed action clip by slug, OR by immutable `clipSha256` hash (exact or >=8-char hex prefix). */
  getAction(slugOrHash, pinnedHash) {
    const db = this.open();
    const hashNeedle = pinnedHash?.trim().toLowerCase();
    if (hashNeedle) {
      const exact = db.prepare("SELECT envelope_json FROM action_versions WHERE clip_sha256 = ?").get(hashNeedle);
      if (exact) return JSON.parse(exact.envelope_json);
      if (hashNeedle.length >= 8 && /^[0-9a-f]+$/.test(hashNeedle)) {
        const pref = db.prepare("SELECT envelope_json FROM action_versions WHERE clip_sha256 LIKE ? LIMIT 1").get(`${hashNeedle}%`);
        if (pref) return JSON.parse(pref.envelope_json);
      }
      return null;
    }
    const key = slugOrHash.trim();
    if (!key) return null;
    const bySlug = db.prepare("SELECT * FROM actions WHERE slug = ?").get(key);
    if (bySlug) return this.rowToAction(bySlug);
    const low = key.toLowerCase();
    if (/^[0-9a-f]{8,64}$/.test(low)) {
      const byHash = db.prepare("SELECT envelope_json FROM action_versions WHERE clip_sha256 LIKE ? LIMIT 1").get(`${low}%`);
      if (byHash) return JSON.parse(byHash.envelope_json);
    }
    return null;
  }
  listActions(opts) {
    const db = this.open();
    const rows = db.prepare("SELECT * FROM actions ORDER BY slug ASC").all();
    const cleanTag = opts?.tag?.trim().toLowerCase();
    const cleanRig = opts?.rigFamily?.trim().toLowerCase();
    return rows.map((r) => summarizeActionClip(this.rowToAction(r))).filter((s) => !cleanTag ? true : s.tags.includes(cleanTag)).filter((s) => !cleanRig ? true : s.rigFamily.toLowerCase().includes(cleanRig));
  }
  deleteAction(slug) {
    const db = this.open();
    const res = db.prepare("DELETE FROM actions WHERE slug = ?").run(slug);
    return Number(res.changes ?? 0) > 0;
  }
  // --------------------------------------------------- Safe Parameterized Query
  query(input = {}) {
    const db = this.open();
    const kind = input.kind ?? "all";
    const limit = Math.max(1, Math.min(100, Math.trunc(input.limit ?? 30)));
    const text = input.text?.trim().toLowerCase() || "";
    const tag = input.tag?.trim().toLowerCase() || "";
    const rigFamily = input.rigFamily?.trim().toLowerCase() || "";
    const rigFp = input.rigFingerprint?.trim().toLowerCase() || "";
    const joint = input.joint?.trim().toLowerCase() || "";
    const totalAssets = Number(db.prepare("SELECT COUNT(*) AS n FROM assets").get()?.n ?? 0);
    const totalActions = Number(db.prepare("SELECT COUNT(*) AS n FROM actions").get()?.n ?? 0);
    const totalVersions = Number(db.prepare("SELECT COUNT(*) AS n FROM action_versions").get()?.n ?? 0);
    let assets = [];
    if (kind === "assets" || kind === "all") {
      assets = this.listAssets().filter((a) => !tag ? true : a.tags.includes(tag)).filter((a) => {
        if (!text) return true;
        return a.slug.toLowerCase().includes(text) || (a.notes ?? "").toLowerCase().includes(text) || a.tags.some((t) => t.includes(text)) || a.defs.some((d) => d.toLowerCase().includes(text));
      }).slice(0, limit);
    }
    let actions = [];
    if (kind === "actions" || kind === "all") {
      actions = this.listActions().filter((c) => !tag ? true : c.tags.includes(tag)).filter((c) => !rigFamily ? true : c.rigFamily.toLowerCase().includes(rigFamily)).filter((c) => !rigFp ? true : (c.rigFingerprint ?? "").toLowerCase().startsWith(rigFp)).filter((c) => !joint ? true : c.channelNames.some((cn) => cn.toLowerCase().includes(joint))).filter((c) => typeof input.minDurationS === "number" ? c.durationS >= input.minDurationS : true).filter((c) => typeof input.maxDurationS === "number" ? c.durationS <= input.maxDurationS : true).filter((c) => {
        if (!text) return true;
        return c.slug.toLowerCase().includes(text) || c.rigFamily.toLowerCase().includes(text) || (c.notes ?? "").toLowerCase().includes(text) || c.tags.some((t) => t.includes(text)) || (c.segments ?? []).some((s) => s.label.toLowerCase().includes(text));
      }).slice(0, limit);
    }
    return {
      assets,
      actions,
      totals: { assets: totalAssets, actions: totalActions, actionVersions: totalVersions }
    };
  }
};

// src/core/store.ts
var SLUG_RE2 = /^[a-z][a-z0-9_-]{0,63}$/;
var DEF_SIG_RE = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/gm;
var PREFERRED_ROOTS = /* @__PURE__ */ new Set(["scene", "main", "root"]);
var ALLOWED_IMPORTS = /* @__PURE__ */ new Set(["sand3d", "numpy", "math", "random"]);
var BANNED_CALL_RE = /\b(eval|exec|open|__import__|compile|globals|locals)\s*\(/;
function validateKitboxSource(slug, source) {
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const impM = /^(?:import\s+([A-Za-z_][\w.]*)|from\s+([A-Za-z_][\w.]*)\s+import\b)/.exec(trimmed);
    if (impM) {
      const mod = (impM[1] ?? impM[2] ?? "").split(".")[0];
      if (!ALLOWED_IMPORTS.has(mod)) {
        throw new Error(
          `kitbox: asset "${slug}" line ${i + 1} imports forbidden module "${mod}" (only sand3d, numpy, math, and random are allowed)`
        );
      }
    }
    const callM = BANNED_CALL_RE.exec(trimmed);
    if (callM && !trimmed.includes(`.${callM[1]}`)) {
      throw new Error(
        `kitbox: asset "${slug}" line ${i + 1} uses forbidden call "${callM[1]}(...)"`
      );
    }
  }
}
var tmpSeq = 0;
function normalizeSlug(raw) {
  const s = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+/, "");
  if (!SLUG_RE2.test(s)) {
    throw new Error(`kitbox: invalid asset slug ${JSON.stringify(raw)} (must start with a-z, allowed a-z0-9_-, max 64 chars)`);
  }
  return s;
}
function extractPartStandaloneSource(fullSource, partName) {
  const lines = fullSource.split(/\r?\n/);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const defM = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/.exec(line);
    if (defM) {
      const start = i;
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        if (cur.trim() === "" || /^\s/.test(cur)) {
          i++;
        } else {
          break;
        }
      }
      blocks.push({ kind: "def", name: defM[1], text: lines.slice(start, i).join("\n").trimEnd() });
    } else {
      const start = i;
      i++;
      while (i < lines.length && !/^def\s+[A-Za-z_]\w*\s*\(/.test(lines[i])) {
        i++;
      }
      const chunk = lines.slice(start, i).join("\n").trimEnd();
      if (chunk.trim()) blocks.push({ kind: "preamble", text: chunk });
    }
  }
  const defMap = /* @__PURE__ */ new Map();
  const defOrder = [];
  for (const b of blocks) {
    if (b.kind === "def" && b.name) {
      defMap.set(b.name, b.text);
      defOrder.push(b.name);
    }
  }
  const needle = partName.trim();
  const exact = defOrder.find((d) => d === needle) ?? defOrder.find((d) => d.toLowerCase() === needle.toLowerCase()) ?? defOrder.find((d) => d.replace(/^_+/, "").toLowerCase() === needle.replace(/^_+/, "").toLowerCase());
  if (!exact) {
    throw new Error(`kitbox: def "${partName}" not found in active program (defined: ${defOrder.join(", ") || "(none)"})`);
  }
  const needed = /* @__PURE__ */ new Set([exact]);
  const queue = [exact];
  while (queue.length > 0) {
    const cur = queue.shift();
    const body = defMap.get(cur) ?? "";
    for (const candidate of defOrder) {
      if (needed.has(candidate)) continue;
      const re = new RegExp(`\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
      if (re.test(body)) {
        needed.add(candidate);
        queue.push(candidate);
      }
    }
  }
  const preamble = blocks.filter((b) => b.kind === "preamble").map((b) => b.text).join("\n\n");
  const includedDefs = defOrder.filter((d) => needed.has(d));
  const defsCode = includedDefs.map((d) => defMap.get(d)).join("\n\n");
  const wrapper = needed.has("scene") ? "" : `
def scene():
    return ${exact}()
`;
  const parts = [preamble, wrapper.trim(), defsCode].filter(Boolean);
  return {
    source: parts.join("\n\n") + "\n",
    defName: exact,
    includedDefs
  };
}
function isCallableZeroArg(rawParams) {
  const cleaned = rawParams.replace(/#[^\n]*/g, "").trim();
  if (!cleaned) return true;
  for (const part of cleaned.split(",")) {
    const p = part.trim();
    if (!p || p === "/" || p === "*" || p.startsWith("*")) continue;
    if (!p.includes("=")) return false;
  }
  return true;
}
function extractTopLevelDefs(source) {
  const defs = [];
  DEF_SIG_RE.lastIndex = 0;
  let m;
  while ((m = DEF_SIG_RE.exec(source)) !== null) {
    defs.push(m[1]);
  }
  return defs;
}
function resolveEntryDef(source) {
  const all = [];
  DEF_SIG_RE.lastIndex = 0;
  let m;
  while ((m = DEF_SIG_RE.exec(source)) !== null) {
    all.push({ name: m[1], zeroArg: isCallableZeroArg(m[2] ?? "") });
  }
  if (all.length === 0) return null;
  const preferred = all.find((d) => d.zeroArg && PREFERRED_ROOTS.has(d.name));
  if (preferred) return preferred.name;
  const zeroArg = all.find((d) => d.zeroArg);
  if (zeroArg) return zeroArg.name;
  return all[0].name;
}
var KitboxStore = class {
  rootDir;
  vault;
  writeChain = Promise.resolve();
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.vault = new KitboxVaultDb(rootDir);
  }
  withLock(fn) {
    const prev = this.writeChain;
    let release;
    this.writeChain = new Promise((resolve2) => {
      release = resolve2;
    });
    return prev.then(fn).finally(release);
  }
  assetPath(slug) {
    return join2(this.rootDir, "assets", `${slug}.py`);
  }
  async save(input) {
    return this.withLock(async () => {
      const slug = normalizeSlug(input.slug);
      const source = input.source.trimEnd() + "\n";
      validateKitboxSource(slug, source);
      const defs = extractTopLevelDefs(source);
      if (defs.length === 0) {
        throw new Error(
          `kitbox: asset "${slug}" contains no top-level def blocks \u2014 wrap your Sand3D geometry in a zero-arg function like: import sand3d as s3d / def ${slug}(): return s3d.group("${slug}", ...)`
        );
      }
      await mkdir(join2(this.rootDir, "assets"), { recursive: true });
      const dst = this.assetPath(slug);
      const tmp = `${dst}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
      const prevMeta = this.vault.getAsset(slug);
      await writeFile(tmp, source, "utf8");
      const meta = {
        slug,
        entryDef: resolveEntryDef(source) ?? defs[0],
        defs,
        tags: (input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
        ...input.notes ? { notes: input.notes.trim() } : {},
        ...input.bboxMm !== void 0 ? { bboxMm: input.bboxMm } : {},
        chars: source.length,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      try {
        this.vault.upsertAsset(meta);
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => void 0);
        throw err;
      }
      try {
        await rename(tmp, dst);
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => void 0);
        if (prevMeta) this.vault.upsertAsset(prevMeta);
        else this.vault.deleteAsset(slug);
        throw err;
      }
      return meta;
    });
  }
  async list(tag, opts) {
    const cleanTag = tag?.trim().toLowerCase();
    const merged = /* @__PURE__ */ new Map();
    const wantPatterns = cleanTag === "pattern" || opts?.includePatterns === true;
    if (wantPatterns) {
      for (const p of BUILTIN_PATTERNS) merged.set(p.meta.slug, p.meta);
    }
    for (const a of this.vault.listAssets()) merged.set(a.slug, a);
    return Array.from(merged.values()).filter((a) => !cleanTag ? true : a.tags.includes(cleanTag)).sort((a, b) => a.slug.localeCompare(b.slug));
  }
  async get(slugRaw) {
    const slug = normalizeSlug(slugRaw);
    const meta = this.vault.getAsset(slug);
    if (meta) {
      try {
        const source = await readFile(this.assetPath(slug), "utf8");
        return { meta, source };
      } catch {
        return null;
      }
    }
    const builtin = BUILTIN_PATTERN_MAP.get(slug);
    return builtin ? { meta: builtin.meta, source: builtin.source } : null;
  }
  async fork(input) {
    return this.withLock(async () => {
      const fromSlug = normalizeSlug(input.fromSlug);
      const toSlug = normalizeSlug(input.toSlug);
      const dbMeta = this.vault.getAsset(fromSlug);
      const baseMeta = dbMeta ?? BUILTIN_PATTERN_MAP.get(fromSlug)?.meta;
      if (!baseMeta) {
        throw new Error(`kitbox: source asset "${fromSlug}" not found`);
      }
      let source = dbMeta ? await readFile(this.assetPath(fromSlug), "utf8") : BUILTIN_PATTERN_MAP.get(fromSlug).source;
      let replacementsApplied = 0;
      for (const rep of input.replacements ?? []) {
        if (!rep.find) continue;
        if (!source.includes(rep.find)) {
          throw new Error(`kitbox: fork replacement target ${JSON.stringify(rep.find)} not found in "${fromSlug}"`);
        }
        source = source.replaceAll(rep.find, rep.replace);
        replacementsApplied += 1;
      }
      source = source.trimEnd() + "\n";
      const defs = extractTopLevelDefs(source);
      if (defs.length === 0) {
        throw new Error(`kitbox: forked asset "${toSlug}" contains no top-level def blocks`);
      }
      await mkdir(join2(this.rootDir, "assets"), { recursive: true });
      const dst = this.assetPath(toSlug);
      const tmp = `${dst}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
      const prevMeta = this.vault.getAsset(toSlug);
      await writeFile(tmp, source, "utf8");
      const nextTags = input.tags !== void 0 ? input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean) : [...baseMeta.tags];
      const nextNotes = input.notes !== void 0 ? input.notes.trim() : baseMeta.notes;
      const nextBbox = input.bboxMm !== void 0 ? input.bboxMm : baseMeta.bboxMm;
      const meta = {
        slug: toSlug,
        entryDef: resolveEntryDef(source) ?? defs[0],
        defs,
        tags: nextTags,
        ...nextNotes ? { notes: nextNotes } : {},
        ...nextBbox !== void 0 ? { bboxMm: nextBbox } : {},
        chars: source.length,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      try {
        this.vault.upsertAsset(meta);
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => void 0);
        throw err;
      }
      try {
        await rename(tmp, dst);
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => void 0);
        if (prevMeta) this.vault.upsertAsset(prevMeta);
        else this.vault.deleteAsset(toSlug);
        throw err;
      }
      return { meta, source, replacementsApplied };
    });
  }
  async remove(slugRaw) {
    return this.withLock(async () => {
      const slug = normalizeSlug(slugRaw);
      const prevMeta = this.vault.getAsset(slug);
      if (!prevMeta) return false;
      const removed = this.vault.deleteAsset(slug);
      if (!removed) return false;
      try {
        await rm(this.assetPath(slug), { force: true });
      } catch (err) {
        this.vault.upsertAsset(prevMeta);
        throw err;
      }
      return true;
    });
  }
  // --------------------------------------------------- Sealed Motion Clips
  async importAction(input) {
    const receipt = importMotionTrack(input);
    if (!receipt.ok || !receipt.clip || input.dryRun) {
      return { ...receipt, saved: false };
    }
    try {
      const summary = await this.withLock(async () => this.vault.saveAction(receipt.clip));
      return { ...receipt, summary, saved: true };
    } catch (err) {
      return {
        ok: false,
        stage: "seal",
        warnings: receipt.warnings,
        errors: [err instanceof Error ? err.message : String(err)],
        saved: false
      };
    }
  }
  getAction(slugOrHash, pinnedHash) {
    return this.vault.getAction(slugOrHash, pinnedHash);
  }
  listActions(opts) {
    return this.vault.listActions(opts);
  }
  async deleteAction(slugRaw) {
    return this.withLock(async () => this.vault.deleteAction(normalizeSlug(slugRaw)));
  }
  queryVault(input) {
    return this.vault.query(input);
  }
  close() {
    this.vault.close();
  }
};

// src/host/index.ts
var name = "dsh-kitbox";
var inject = [];
function msg(err) {
  return err instanceof Error ? err.message : String(err);
}
function renderJson(_args, value) {
  return [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }];
}
function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(body));
  res.end(body);
}
function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error(`body exceeds ${limit} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolveBody({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolveBody(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {});
      } catch {
        reject(new Error("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}
var KITBOX_PARTS_CAP = 60;
function compactBuild(out) {
  const parts = Array.isArray(out.parts) ? out.parts : null;
  if (!parts || parts.length <= KITBOX_PARTS_CAP) {
    return parts ? { ...out, partCount: parts.length } : out;
  }
  return { ...out, partCount: parts.length, partsTruncated: true, parts: parts.slice(0, KITBOX_PARTS_CAP) };
}
function withOptionalService(ctx, key, isValid, fn) {
  const read = (c) => {
    try {
      const svc = c?.[key];
      return isValid(svc) ? svc : void 0;
    } catch {
      return void 0;
    }
  };
  if (typeof ctx.inject === "function") {
    ctx.inject([key], (innerCtx) => {
      const svc = read(innerCtx);
      if (svc) fn(innerCtx, svc);
    });
  } else {
    const svc = read(ctx);
    if (svc) fn(ctx, svc);
  }
}
function apply(ctx, rawConfig) {
  const dshHome = process.env.DSH_HOME?.trim() || join3(homedir(), ".dsh-wunderkammer");
  const storeDir = resolve(
    typeof rawConfig?.storeDir === "string" && rawConfig.storeDir.trim() ? rawConfig.storeDir.trim() : process.env.KITBOX_STORE_DIR?.trim() || join3(dshHome, "kitbox")
  );
  const store = new KitboxStore(storeDir);
  let spruePeer = null;
  const errors = [];
  const recordErr = (where, err) => {
    errors.push({ at: (/* @__PURE__ */ new Date()).toISOString(), where, message: msg(err) });
    if (errors.length > 50) errors.splice(0, errors.length - 50);
  };
  if (typeof ctx.provide === "function") {
    try {
      ctx.provide("kitbox", store);
    } catch (err) {
      recordErr("provide:kitbox", err);
    }
  }
  withOptionalService(
    ctx,
    "sprue",
    (v) => Boolean(v && typeof v.load === "function"),
    (_c, svc) => {
      spruePeer = svc;
    }
  );
  const guard = async (where, run) => {
    try {
      return await run();
    } catch (err) {
      recordErr(where, err);
      return { ok: false, error: msg(err) };
    }
  };
  const toolDefs = [
    {
      name: "kitbox_save",
      description: "[kitbox \xB7 vault] Save a named reusable Sand3D Musterst\xFCck asset into the Kitbox vault for later composition on dsh-plinth. Pass explicit `source` Python, or omit `source` to stash the current active dsh-sprue draft directly.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: 'Unique asset slug (lowercase a-z0-9_-, e.g. "lamppost", "pine_tree").' },
          source: { type: "string", description: "Optional complete Sand3D Python source; omit to stash the active dsh-sprue program." },
          tags: { type: "array", items: { type: "string" }, description: 'Optional theme/zone tags (e.g. ["winter", "street"]).' },
          notes: { type: "string", description: "Optional brief note about scale or anchor convention." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_save", async () => {
        const explicitSource = typeof args.source === "string" && args.source.trim().length > 0 ? args.source : null;
        if (explicitSource) {
          const slug = normalizeSlug(String(args.slug ?? ""));
          validateKitboxSource(slug, explicitSource);
          if (!resolveEntryDef(explicitSource)) {
            throw new Error(
              `kitbox: asset "${slug}" has no top-level def \u2014 wrap the Sand3D geometry in a zero-arg \`def ${slug}():\` (or \`def scene():\`) returning \`s3d.group(...)\``
            );
          }
          let compiled = false;
          let bboxMm = null;
          let partCount;
          let buildMs;
          let warnings;
          if (spruePeer && typeof spruePeer.compileCheck === "function") {
            const check = await spruePeer.compileCheck(explicitSource);
            if (!check?.ok) {
              return {
                ok: false,
                compiled: false,
                stage: check?.stage ?? "compile",
                error: check?.error ?? "Sand3D compile check failed \u2014 fix the script and retry kitbox_save",
                ...check?.line !== void 0 ? { line: check.line } : {},
                ...check?.def !== void 0 ? { def: check.def } : {},
                ...check?.buildMs !== void 0 ? { buildMs: check.buildMs } : {}
              };
            }
            compiled = true;
            bboxMm = check.totalBboxMm ?? null;
            partCount = check.partCount;
            buildMs = check.buildMs;
            warnings = check.warnings;
          }
          return {
            ok: true,
            compiled,
            ...partCount !== void 0 ? { partCount } : {},
            ...buildMs !== void 0 ? { buildMs } : {},
            ...warnings && warnings.length > 0 ? { warnings } : {},
            asset: await store.save({
              slug,
              source: explicitSource,
              ...compiled ? { bboxMm } : {},
              ...Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {},
              ...typeof args.notes === "string" ? { notes: args.notes } : {}
            })
          };
        }
        if (!spruePeer) {
          return { ok: false, error: "dsh-sprue peer service unavailable \u2014 pass explicit source to kitbox_save" };
        }
        const loaded = await spruePeer.load();
        if (!loaded?.ok || typeof loaded.source !== "string") {
          const stCheck = await spruePeer.state().catch(() => null);
          if (stCheck?.hasBuild) {
            return {
              ok: false,
              error: "Active sprue scene is a frozen imported mesh (no parametric program.py) \u2014 Kitbox only stores parametric Sand3D scripts. Re-draft it as a Sand3D def first, or pass explicit source to kitbox_save."
            };
          }
          return { ok: false, error: loaded?.error ?? "no active sprue program to stash" };
        }
        const st = await spruePeer.state().catch(() => ({ totalBboxMm: null }));
        const asset = await store.save({
          slug: String(args.slug ?? ""),
          source: loaded.source,
          bboxMm: st?.totalBboxMm ?? null,
          ...Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {},
          ...typeof args.notes === "string" ? { notes: args.notes } : {}
        });
        return { ok: true, fromRev: loaded.rev ?? null, asset };
      })
    },
    {
      name: "kitbox_stash_current",
      description: "[kitbox \xB7 vault] Stash the current active dsh-sprue scene (or a single named `def` via `part`) straight into the Kitbox vault by slug \u2014 extracts imports/constants/helper defs, compile-checks standalone, and captures measured bboxMm with zero manual copy-paste.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: 'Asset slug to save under (e.g. "gift_sled", "cafe_chair", "hero_moth").' },
          part: {
            type: "string",
            description: "Optional top-level def name to extract standalone from a multi-part scene (includes transitive helpers & constants)."
          },
          tags: { type: "array", items: { type: "string" }, description: "Optional theme/zone tags." },
          notes: { type: "string", description: "Optional note." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_stash_current", async () => {
        if (!spruePeer) {
          return { ok: false, error: "dsh-sprue peer service unavailable \u2014 pass source to kitbox_save instead" };
        }
        const loaded = await spruePeer.load();
        if (!loaded?.ok || typeof loaded.source !== "string") {
          const stCheck = await spruePeer.state().catch(() => null);
          if (stCheck?.hasBuild) {
            return {
              ok: false,
              error: "Active sprue scene is a frozen imported mesh (no parametric program.py) \u2014 Kitbox only stores parametric Sand3D scripts. Re-draft it as a Sand3D def first, or pass explicit source to kitbox_save."
            };
          }
          return { ok: false, error: loaded?.error ?? "no active sprue program to stash" };
        }
        const partName = typeof args.part === "string" && args.part.trim() ? args.part.trim() : null;
        let sourceToSave = loaded.source;
        let bboxMm = null;
        let extractedDefs;
        if (partName) {
          const extracted = extractPartStandaloneSource(loaded.source, partName);
          sourceToSave = extracted.source;
          extractedDefs = extracted.includedDefs;
          if (typeof spruePeer.compileCheck === "function") {
            const check = await spruePeer.compileCheck(sourceToSave);
            if (!check.ok) {
              return {
                ok: false,
                stage: check.stage ?? "build",
                error: `extracted def "${extracted.defName}" failed standalone compileCheck: ${check.error ?? "build error"}`,
                ...check.line !== void 0 ? { line: check.line } : {},
                ...check.def !== void 0 ? { def: check.def } : {}
              };
            }
            bboxMm = check.totalBboxMm ?? null;
          }
        } else {
          const st = await spruePeer.state().catch(() => ({ totalBboxMm: null }));
          bboxMm = st?.totalBboxMm ?? null;
        }
        const asset = await store.save({
          slug: String(args.slug ?? ""),
          source: sourceToSave,
          bboxMm,
          ...Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {},
          ...typeof args.notes === "string" ? { notes: args.notes } : {}
        });
        return {
          ok: true,
          fromRev: loaded.rev ?? null,
          ...extractedDefs ? { extractedPart: partName, includedDefs: extractedDefs } : {},
          asset
        };
      })
    },
    {
      name: "kitbox_list",
      description: '[kitbox \xB7 vault] List all saved reusable Musterst\xFCck assets in the Kitbox (optionally filtered by tag). Pass tag="pattern" to list curated built-in starter meta-patterns (pattern_terrain_ridged, pattern_water_surface, pattern_russian_doll_building, pattern_fk_figure_rig).',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          tag: { type: "string", description: "Optional tag filter." }
        }
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_list", async () => {
        const assets = await store.list(typeof args.tag === "string" ? args.tag : void 0);
        return { ok: true, count: assets.length, assets };
      })
    },
    {
      name: "kitbox_get",
      description: "[kitbox \xB7 vault] Read one Kitbox asset metadata and Sand3D source by slug.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: "Asset slug to retrieve." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_get", async () => {
        const found = await store.get(String(args.slug ?? ""));
        if (!found) return { ok: false, error: `kitbox asset "${String(args.slug ?? "")}" not found` };
        return { ok: true, ...found };
      })
    },
    {
      name: "kitbox_load",
      description: "[kitbox \xB7 vault] Load a saved Kitbox Musterst\xFCck asset back onto the active dsh-sprue workbench and build it so you can inspect, patch, or re-draft it.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: "Asset slug to load onto dsh-sprue." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_load", async () => {
        if (!spruePeer || typeof spruePeer.patch !== "function") {
          return { ok: false, error: "dsh-sprue peer service unavailable \u2014 use kitbox_get instead" };
        }
        const slug = String(args.slug ?? "");
        const found = await store.get(slug);
        if (!found) return { ok: false, error: `kitbox asset "${slug}" not found` };
        const buildRes = await spruePeer.patch({
          source: found.source,
          note: `kitbox: loaded ${found.meta.slug}`
        });
        return compactBuild({ ...buildRes, loadedSlug: found.meta.slug });
      })
    },
    {
      name: "kitbox_fork",
      description: "[kitbox \xB7 vault] Fork an existing Kitbox Musterst\xFCck asset under a new slug with optional literal parameter/color/pose replacements (eliminates rewriting large programs from memory for variants, poses, or cast members). Optionally load & compile on dsh-sprue.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          fromSlug: { type: "string", description: "Existing source asset slug to clone." },
          toSlug: { type: "string", description: 'New variant asset slug (e.g. "cat_sit", "person_02").' },
          replacements: {
            type: "array",
            description: "Optional literal string replacements applied in order to the cloned Sand3D source.",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                find: { type: "string" },
                replace: { type: "string" }
              },
              required: ["find", "replace"]
            }
          },
          tags: { type: "array", items: { type: "string" }, description: "Optional replacement tags (inherits source tags if omitted)." },
          notes: { type: "string", description: "Optional note for the forked variant." },
          loadOnStage: {
            type: "boolean",
            description: "When true, immediately load and compile the forked variant on dsh-sprue (default false)."
          }
        },
        required: ["fromSlug", "toSlug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_fork", async () => {
        const replacements = Array.isArray(args.replacements) ? args.replacements.filter((r) => Boolean(r && typeof r.find === "string" && typeof r.replace === "string")).map((r) => ({ find: r.find, replace: r.replace })) : void 0;
        const forked = await store.fork({
          fromSlug: String(args.fromSlug ?? ""),
          toSlug: String(args.toSlug ?? ""),
          ...replacements ? { replacements } : {},
          ...Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {},
          ...typeof args.notes === "string" ? { notes: args.notes } : {}
        });
        if (args.loadOnStage === true) {
          if (!spruePeer || typeof spruePeer.patch !== "function") {
            return { ok: true, asset: forked.meta, replacementsApplied: forked.replacementsApplied, stageLoaded: false };
          }
          const buildRes = await spruePeer.patch({
            source: forked.source,
            note: `kitbox: forked ${String(args.fromSlug ?? "")} -> ${forked.meta.slug}`
          });
          if (buildRes?.ok && buildRes.totalBboxMm !== void 0) {
            await store.save({
              slug: forked.meta.slug,
              source: forked.source,
              tags: forked.meta.tags,
              notes: forked.meta.notes,
              bboxMm: buildRes.totalBboxMm
            });
          }
          return compactBuild({
            ...buildRes,
            forkedFrom: String(args.fromSlug ?? ""),
            asset: forked.meta,
            replacementsApplied: forked.replacementsApplied,
            stageLoaded: true
          });
        }
        return {
          ok: true,
          forkedFrom: String(args.fromSlug ?? ""),
          asset: forked.meta,
          replacementsApplied: forked.replacementsApplied,
          stageLoaded: false
        };
      })
    },
    {
      name: "kitbox_remove",
      description: "[kitbox \xB7 vault] Remove an asset from the Kitbox vault by slug.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: "Asset slug to delete." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_remove", async () => {
        const removed = await store.remove(String(args.slug ?? ""));
        return { ok: removed, slug: String(args.slug ?? "") };
      })
    },
    {
      name: "kitbox_import_action",
      description: "[kitbox \xB7 motion vault] Deterministically import, clean (idle trim, single-frame spike filter, error-bounded keyframe decimation), rig-bind, and SHA-256 seal a reusable motion clip (`wk.action.v1`) into the embedded SQLite vault (`vault.db`). Accepts CSV, pose_frame JSON, or wk.action.v1 JSON via inline `data` or local `filePath`. Never throws or crashes on bad data; pass `dryRun: true` to inspect cleanup stats before committing.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: 'Unique action clip slug (e.g. "shaolin_bow_stance", "wave_hello").' },
          data: { type: "string", description: "Inline UTF-8 CSV or JSON pose track (omit when using filePath)." },
          filePath: { type: "string", description: "Optional path to a local CSV/JSON pose track file (e.g. uploaded attachment path)." },
          format: { type: "string", enum: ["auto", "csv", "json"], description: 'Input format hint (default "auto").' },
          rigFamily: { type: "string", description: 'Target rig family label (e.g. "puppenspiel_cast", "doll_v0_human_31dof").' },
          rigFingerprint: { type: "string", description: "Optional canonical SHA-256 rig fingerprint binding." },
          fps: { type: "number", description: "Fallback FPS when CSV uses a frame index column (default 10)." },
          trimIdle: { type: "boolean", description: "Trim leading/trailing flat idle spans like intro talking (default true)." },
          maxSpikeDeg: { type: "number", description: "Isolated single-frame jump spike filter threshold in deg (default 45; 0 disables)." },
          epsilonDeg: { type: "number", description: "Ramer-Douglas-Peucker decimation max error in deg (default 1.0; 0 keeps all keys)." },
          allowedJoints: { type: "array", items: { type: "string" }, description: "Optional target rig joint allowlist." },
          jointMap: { type: "object", additionalProperties: { type: "string" }, description: "Optional source->target joint rename map." },
          tags: { type: "array", items: { type: "string" }, description: 'Search tags (e.g. ["shaolin", "puppenspiel", "stance"]).' },
          notes: { type: "string", description: "Optional human notes." },
          dryRun: { type: "boolean", description: "When true, run parse/filter/decimation and return stats without saving." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object", additionalProperties: true }, render: renderJson },
      execute: (args) => guard("kitbox_import_action", async () => {
        let payload = typeof args.data === "string" ? args.data : "";
        if (!payload.trim() && typeof args.filePath === "string" && args.filePath.trim()) {
          try {
            payload = await readFile2(args.filePath.trim(), "utf8");
          } catch (err) {
            return {
              ok: false,
              stage: "parse",
              saved: false,
              warnings: [],
              errors: [`cannot read filePath "${args.filePath.trim()}": ${msg(err)}`]
            };
          }
        }
        const res = await store.importAction({
          slug: String(args.slug ?? ""),
          data: payload,
          format: args.format === "csv" || args.format === "json" ? args.format : "auto",
          rigFamily: typeof args.rigFamily === "string" ? args.rigFamily : void 0,
          rigFingerprint: typeof args.rigFingerprint === "string" ? args.rigFingerprint : void 0,
          fps: typeof args.fps === "number" && Number.isFinite(args.fps) ? args.fps : void 0,
          trimIdle: typeof args.trimIdle === "boolean" ? args.trimIdle : void 0,
          maxSpikeDeg: typeof args.maxSpikeDeg === "number" && Number.isFinite(args.maxSpikeDeg) ? args.maxSpikeDeg : void 0,
          epsilonDeg: typeof args.epsilonDeg === "number" && Number.isFinite(args.epsilonDeg) ? args.epsilonDeg : void 0,
          allowedJoints: Array.isArray(args.allowedJoints) ? args.allowedJoints.map(String) : void 0,
          jointMap: args.jointMap && typeof args.jointMap === "object" && !Array.isArray(args.jointMap) ? args.jointMap : void 0,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : void 0,
          notes: typeof args.notes === "string" ? args.notes : void 0,
          dryRun: args.dryRun === true
        });
        const { clip: _omit, ...compact } = res;
        return compact;
      })
    },
    {
      name: "kitbox_query",
      description: "[kitbox \xB7 sqlite vault] Safe read-only structured query over the embedded SQLite Kitbox vault (`vault.db`) across Sand3D Musterst\xFCck assets and sealed `wk.action.v1` motion clips. Filter by text, tag, rigFamily, rigFingerprint, joint name, or duration without dumping the whole vault into context.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          kind: { type: "string", enum: ["assets", "actions", "all"], description: 'What to search: "assets", "actions", or "all" (default).' },
          text: { type: "string", description: "Substring match across slug, notes, tags, defs, rigFamily, or segment labels." },
          tag: { type: "string", description: "Exact tag filter." },
          rigFamily: { type: "string", description: 'Rig family substring filter for motion clips (e.g. "puppenspiel").' },
          rigFingerprint: { type: "string", description: "Rig fingerprint hex prefix filter." },
          joint: { type: "string", description: 'Joint channel substring filter for motion clips (e.g. "hum_knee_L").' },
          minDurationS: { type: "number", description: "Minimum clip duration in seconds." },
          maxDurationS: { type: "number", description: "Maximum clip duration in seconds." },
          limit: { type: "integer", description: "Max rows per kind (1..100, default 30)." }
        }
      },
      output: { schema: { type: "object", additionalProperties: true }, render: renderJson },
      execute: (args) => guard("kitbox_query", async () => {
        const kind = args.kind === "assets" || args.kind === "actions" ? args.kind : "all";
        const result = store.queryVault({
          kind,
          text: typeof args.text === "string" ? args.text : void 0,
          tag: typeof args.tag === "string" ? args.tag : void 0,
          rigFamily: typeof args.rigFamily === "string" ? args.rigFamily : void 0,
          rigFingerprint: typeof args.rigFingerprint === "string" ? args.rigFingerprint : void 0,
          joint: typeof args.joint === "string" ? args.joint : void 0,
          minDurationS: typeof args.minDurationS === "number" && Number.isFinite(args.minDurationS) ? args.minDurationS : void 0,
          maxDurationS: typeof args.maxDurationS === "number" && Number.isFinite(args.maxDurationS) ? args.maxDurationS : void 0,
          limit: typeof args.limit === "number" && Number.isFinite(args.limit) ? args.limit : void 0
        });
        return { ok: true, ...result };
      })
    }
  ];
  withOptionalService(
    ctx,
    "tools",
    (v) => Boolean(v && typeof v.register === "function"),
    (toolCtx, tools) => {
      for (const def of toolDefs) {
        const dispose = tools.register(def);
        toolCtx.effect(() => dispose, `${name}: tool ${def.name}`);
      }
    }
  );
  withOptionalService(
    ctx,
    "webServer",
    (v) => Boolean(v && typeof v.register === "function"),
    (routeCtx, webServer) => {
      const disposeHealth = webServer.register({
        kind: "exact",
        path: "/api/kitbox/health",
        handler: async (_req, res) => {
          const q = store.queryVault({ limit: 1 });
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: "0.2.0",
            storeDir,
            vaultDb: store.vault.dbPath,
            assetCount: q.totals.assets,
            actionCount: q.totals.actions,
            actionVersionCount: q.totals.actionVersions,
            sprueConnected: spruePeer !== null,
            observerErrors: errors.length,
            lastObserverError: errors[errors.length - 1] ?? null
          });
        }
      });
      routeCtx.effect(() => disposeHealth, `${name}: route /api/kitbox/health`);
      const disposeList = webServer.register({
        kind: "exact",
        path: "/api/kitbox/assets",
        handler: async (_req, res) => {
          sendJson(res, 200, { ok: true, assets: await store.list() });
        }
      });
      routeCtx.effect(() => disposeList, `${name}: route /api/kitbox/assets`);
      const disposeLoad = webServer.register({
        kind: "exact",
        path: "/api/kitbox/load",
        handler: async (req, res) => {
          if (req.method !== "POST") {
            sendJson(res, 405, { ok: false, error: "POST required" });
            return;
          }
          try {
            const body = await readJsonBody(req);
            const slug = typeof body.slug === "string" ? body.slug.trim() : "";
            if (!slug) {
              sendJson(res, 400, { ok: false, error: "slug is required" });
              return;
            }
            if (!spruePeer || typeof spruePeer.patch !== "function") {
              sendJson(res, 503, { ok: false, error: "dsh-sprue peer service unavailable" });
              return;
            }
            const found = await store.get(slug);
            if (!found) {
              sendJson(res, 404, { ok: false, error: `kitbox asset "${slug}" not found` });
              return;
            }
            const buildRes = await spruePeer.patch({
              source: found.source,
              note: `kitbox: loaded ${found.meta.slug}`
            });
            sendJson(res, buildRes?.ok === false ? 422 : 200, compactBuild({ ...buildRes, loadedSlug: found.meta.slug }));
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) });
          }
        }
      });
      routeCtx.effect(() => disposeLoad, `${name}: route /api/kitbox/load`);
      const disposeActions = webServer.register({
        kind: "exact",
        path: "/api/kitbox/actions",
        handler: async (req, res) => {
          try {
            const url = new URL(req.url || "/", "http://127.0.0.1");
            const q = store.queryVault({
              kind: "actions",
              text: url.searchParams.get("text") ?? void 0,
              tag: url.searchParams.get("tag") ?? void 0,
              rigFamily: url.searchParams.get("rigFamily") ?? void 0,
              joint: url.searchParams.get("joint") ?? void 0
            });
            sendJson(res, 200, { ok: true, actions: q.actions, totals: q.totals });
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) });
          }
        }
      });
      routeCtx.effect(() => disposeActions, `${name}: route /api/kitbox/actions`);
      const disposeActionGet = webServer.register({
        kind: "exact",
        path: "/api/kitbox/action",
        handler: async (req, res) => {
          try {
            const url = new URL(req.url || "/", "http://127.0.0.1");
            const slug = url.searchParams.get("slug")?.trim() ?? "";
            const hash = url.searchParams.get("hash")?.trim() ?? void 0;
            if (!slug && !hash) {
              sendJson(res, 400, { ok: false, error: "slug or hash query param required" });
              return;
            }
            const clip = store.getAction(slug, hash);
            if (!clip) {
              sendJson(res, 404, { ok: false, error: `action clip "${slug || hash}" not found` });
              return;
            }
            sendJson(res, 200, { ok: true, clip });
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) });
          }
        }
      });
      routeCtx.effect(() => disposeActionGet, `${name}: route /api/kitbox/action`);
      const disposeActionImport = webServer.register({
        kind: "exact",
        path: "/api/kitbox/action/import",
        handler: async (req, res) => {
          if (req.method !== "POST") {
            sendJson(res, 405, { ok: false, error: "POST required" });
            return;
          }
          try {
            const body = await readJsonBody(req, 8 * 1024 * 1024);
            const receipt = await store.importAction({
              slug: typeof body.slug === "string" ? body.slug : "",
              data: typeof body.data === "string" ? body.data : "",
              format: body.format === "csv" || body.format === "json" ? body.format : "auto",
              rigFamily: typeof body.rigFamily === "string" ? body.rigFamily : void 0,
              rigFingerprint: typeof body.rigFingerprint === "string" ? body.rigFingerprint : void 0,
              fps: typeof body.fps === "number" ? body.fps : void 0,
              trimIdle: typeof body.trimIdle === "boolean" ? body.trimIdle : void 0,
              maxSpikeDeg: typeof body.maxSpikeDeg === "number" ? body.maxSpikeDeg : void 0,
              epsilonDeg: typeof body.epsilonDeg === "number" ? body.epsilonDeg : void 0,
              allowedJoints: Array.isArray(body.allowedJoints) ? body.allowedJoints.map(String) : void 0,
              tags: Array.isArray(body.tags) ? body.tags.map(String) : void 0,
              notes: typeof body.notes === "string" ? body.notes : void 0,
              dryRun: body.dryRun === true
            });
            const { clip: _omit, ...compact } = receipt;
            sendJson(res, receipt.ok ? 200 : 422, compact);
          } catch (err) {
            sendJson(res, 400, { ok: false, stage: "parse", saved: false, warnings: [], errors: [msg(err)] });
          }
        }
      });
      routeCtx.effect(() => disposeActionImport, `${name}: route /api/kitbox/action/import`);
    }
  );
}
export {
  KitboxStore,
  apply,
  inject,
  name
};
//# sourceMappingURL=index.js.map
