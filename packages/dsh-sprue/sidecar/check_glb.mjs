#!/usr/bin/env node
// Deterministic GLB inspector: parses the 12-byte header + JSON chunk (+ BIN chunk)
// and lists scene/mesh/node names. No rendering, no vision.
// Usage: node check_glb.mjs file.glb [more.glb ...]
import { readFileSync } from "node:fs";

function inspect(path) {
  const buf = readFileSync(path);
  if (buf.length < 12) throw new Error(`${path}: too short`);
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const length = buf.readUInt32LE(8);
  if (magic !== 0x46546c67) throw new Error(`${path}: bad magic (not GLB)`);
  if (version !== 2) throw new Error(`${path}: unexpected glTF version ${version}`);
  if (length !== buf.length) throw new Error(`${path}: header length ${length} != file ${buf.length}`);

  let off = 12;
  let json = null;
  let binBytes = 0;
  const chunks = [];
  while (off + 8 <= buf.length) {
    const chunkLen = buf.readUInt32LE(off);
    const chunkType = buf.readUInt32LE(off + 4);
    const body = buf.subarray(off + 8, off + 8 + chunkLen);
    chunks.push({ type: chunkType === 0x4e4f534a ? "JSON" : chunkType === 0x004e4942 ? "BIN" : `0x${chunkType.toString(16)}`, bytes: chunkLen });
    if (chunkType === 0x4e4f534a) json = JSON.parse(body.toString("utf8"));
    if (chunkType === 0x004e4942) binBytes = chunkLen;
    off += 8 + chunkLen;
  }
  if (!json) throw new Error(`${path}: no JSON chunk`);

  const sceneIdx = json.scene ?? 0;
  const scene = json.scenes?.[sceneIdx];
  const roots = (scene?.nodes ?? []).map((i) => json.nodes[i]?.name ?? `(node ${i})`);
  const nodes = (json.nodes ?? []).map((n, i) => ({
    i,
    name: n.name ?? null,
    mesh: n.mesh !== undefined ? (json.meshes[n.mesh]?.name ?? null) : undefined,
    children: (n.children ?? []).map((c) => json.nodes[c]?.name ?? null),
  }));
  const meshes = (json.meshes ?? []).map((m) => ({
    name: m.name ?? null,
    primitives: m.primitives?.length ?? 0,
  }));
  return {
    file: path,
    bytes: buf.length,
    version,
    chunks,
    binBytes,
    generator: json.asset?.generator ?? null,
    sceneRoots: roots,
    nodes,
    meshes,
  };
}

const out = process.argv.slice(2).map(inspect);
console.log(JSON.stringify(out, null, 1));