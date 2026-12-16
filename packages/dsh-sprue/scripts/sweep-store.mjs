#!/usr/bin/env node
/**
 * scripts/sweep-store.mjs — operator disk hygiene for the sprue model store.
 *
 * Walks the store root and deletes model dirs (each `$DSH_HOME/sprue/<id>/`)
 * per mode:
 *
 *   --idle-days N   delete models whose meta.json `updatedAt` (fallback: dir
 *                   mtime) is older than N days
 *   --all           delete every model dir
 *   --dry-run       report only — combine with the flags above to preview
 *
 * With no mode flag the script reports in dry-run mode (safe default).
 * Age comes from meta.json — the same field the pane shows — so a dir whose
 * mtime was touched but whose model is old still sweeps correctly.
 * Non-directories and symlinks are skipped; the store root itself is never
 * deleted. Note: the sweep does not know which model a running host has open;
 * a swept active model is recreated empty on next use (the service re-inits
 * the store), but stop the host first if you want a clean slate.
 *
 * Store dir resolution (mirrors src/host/config.ts):
 *   --store-dir  >  $SPRUE_STORE_DIR  >  $DSH_HOME/sprue  >  ~/.dsh/sprue
 *
 * Exit codes: 0 success (incl. dry-run and missing store), 2 usage error.
 */
import { readdir, rm, stat, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

function usage() {
  console.log(`usage: node scripts/sweep-store.mjs [--store-dir PATH] [--idle-days N] [--all] [--dry-run]

  --store-dir PATH   store root to sweep (default: env-resolved, see header)
  --idle-days N      delete models idle longer than N days (0 = everything)
  --all              delete every model dir
  --dry-run          report only; no mode flag implies dry-run`)
}

function parseArgs(argv) {
  const opts = { storeDir: undefined, idleDays: null, all: false, dryRun: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--store-dir') opts.storeDir = argv[++i]
    else if (a === '--idle-days') opts.idleDays = Number(argv[++i])
    else if (a === '--all') opts.all = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '-h' || a === '--help') opts.help = true
    else throw new Error(`unknown argument: ${a}`)
  }
  if (opts.help) return opts
  if (opts.idleDays !== null && (!Number.isFinite(opts.idleDays) || opts.idleDays < 0)) {
    throw new Error('--idle-days needs a finite number >= 0')
  }
  if (opts.idleDays !== null && opts.all) {
    throw new Error('pick one mode: --idle-days N or --all (not both)')
  }
  if (opts.idleDays === null && !opts.all) opts.dryRun = true // no mode → report only
  return opts
}

function resolveStoreDir(flag) {
  if (flag) return flag
  const env = process.env.SPRUE_STORE_DIR
  if (env) return env
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(dshHome, 'sprue')
}

async function modelAge(entryDir) {
  try {
    const meta = JSON.parse(await readFile(join(entryDir, 'meta.json'), 'utf8'))
    const t = Date.parse(meta.updatedAt ?? '')
    if (Number.isFinite(t)) {
      return { ageDays: (Date.now() - t) / 86_400_000, rev: meta.rev ?? 0, updatedAt: meta.updatedAt }
    }
  } catch {
    /* no/unreadable meta → fall back to dir mtime */
  }
  const s = await stat(entryDir)
  return { ageDays: (Date.now() - s.mtimeMs) / 86_400_000, rev: null, updatedAt: null }
}

async function dirSizeBytes(dir) {
  let total = 0
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()
    let entries
    try {
      entries = await readdir(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const p = join(cur, e.name)
      if (e.isDirectory()) stack.push(p)
      else if (e.isFile()) {
        try {
          total += (await stat(p)).size
        } catch {
          /* vanished mid-walk — skip */
        }
      }
    }
  }
  return total
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`sweep-store: ${err.message}`)
    usage()
    process.exit(2)
  }
  if (opts.help) {
    usage()
    process.exit(0)
  }

  const storeDir = resolveStoreDir(opts.storeDir)
  console.log(`sprue store: ${storeDir}`)

  let entries
  try {
    entries = await readdir(storeDir, { withFileTypes: true })
  } catch {
    console.log('no store dir yet — nothing to sweep.')
    process.exit(0)
  }

  // Dirent.isDirectory() is lstat-based: symlinked dirs report false → skipped.
  const modelDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort()
  if (modelDirs.length === 0) {
    console.log('0 model dirs — nothing to sweep.')
    process.exit(0)
  }

  const destructive = !opts.dryRun
  let sweptCount = 0
  let freedBytes = 0

  for (const name of modelDirs) {
    const entryDir = join(storeDir, name)
    const { ageDays, rev, updatedAt } = await modelAge(entryDir)
    const sweep = opts.all || (opts.idleDays !== null && ageDays > opts.idleDays)
    const tag = sweep ? 'sweep' : 'keep '
    const age = `${ageDays < 1 ? `${Math.round(ageDays * 24)}h` : `${ageDays.toFixed(1)}d`}`.padStart(6)
    const revStr = rev === null ? 'rev  ?' : `rev ${String(rev).padStart(3)}`
    const upd = updatedAt ? `updated ${updatedAt}` : 'no meta (dir mtime)'
    console.log(`[${tag}] ${name.padEnd(16)} ${revStr}  age ${age}  ${upd}`)
    if (!sweep) continue
    const bytes = await dirSizeBytes(entryDir)
    if (destructive) {
      await rm(entryDir, { recursive: true, force: true })
    }
    sweptCount++
    freedBytes += bytes
    if (destructive) console.log(`         └─ removed ${fmtBytes(bytes)}`)
  }

  const mode = opts.dryRun ? 'dry-run' : 'swept'
  console.log(
    `${modelDirs.length} model dirs · ${sweptCount} to sweep · ${fmtBytes(freedBytes)} ${
      opts.dryRun ? 'would be freed' : 'freed'
    } (${mode})`,
  )
}

main().catch((err) => {
  console.error(`sweep-store: ${err?.stack ?? err}`)
  process.exit(1)
})