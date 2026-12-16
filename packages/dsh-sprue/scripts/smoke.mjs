#!/usr/bin/env node
/**
 * dsh-sprue M5 smoke — air-gapped :3090 boot with a TEMPORARY DSH_HOME.
 *
 * Verifies (handover L142-144):
 *   1. the plugin's host face mounts: GET /api/sprue/health → 200
 *   2. the client face serves cleanly: the `??` combo URL from the boot
 *      HTML delivers lib/client.js (direct 404 is by design — L83)
 *
 * Isolation law: only the exact spawned child PID is killed; the temp
 * DSH_HOME is removed afterwards. Nothing in the real ~/.dsh is touched
 * except a READ-ONLY module-resolution symlink to the shared
 * profiles/node_modules/@deepseek-ai store (no data crosses over).
 *
 * Usage: node scripts/smoke.mjs [--keep] [--port 3090]
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm, symlink, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const HARNESS_BIN = '/home/hagbard/dev/deepseek-harness/apps/cli/lib/bin.js'
const REAL_AI_STORE = '/home/hagbard/.dsh/profiles/node_modules/@deepseek-ai'
const PORT = Number(process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : 3090)
const KEEP = process.argv.includes('--keep')

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

async function waitForHttp(url, timeoutMs = 90_000, headers = {}) {
  const deadline = Date.now() + timeoutMs
  let lastErr = ''
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3_000), headers })
      return { res, lastErr }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
      await new Promise((r) => setTimeout(r, 1_000))
    }
  }
  throw new Error(`timeout waiting for ${url}: ${lastErr}`)
}

/** Wait for the "dsh web: http://…?token=…" boot line and return its URL. */
async function waitForBootUrl(timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const m = /dsh web:\s*(http:\/\/\S+)/.exec(bootLog)
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('timeout waiting for boot URL line')
}

// ---------------------------------------------------------------- scaffold

const home = await mkdtemp(join(tmpdir(), 'sprue-smoke-'))
const profileDir = join(home, 'profiles', 'web')
const profileModules = join(profileDir, 'node_modules')

await mkdir(profileModules, { recursive: true })
await writeFile(join(profileDir, 'package.json'), JSON.stringify(
  {
    name: 'dsh-profile-web',
    private: true,
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-sprue'],
        patchReload: 'startup',
      },
    },
    dependencies: { 'dsh-sprue': `link:${ROOT}` },
  },
  null,
  2,
))

// plugin under test + read-only @deepseek-ai module store (resolution only)
await symlink(ROOT, join(profileModules, 'dsh-sprue'))
if (existsSync(REAL_AI_STORE)) {
  await symlink(REAL_AI_STORE, join(profileModules, '@deepseek-ai'))
}

// ------------------------------------------------------------------- boot

const child = spawn(
  process.execPath,
  [HARNESS_BIN, 'web', '--port', String(PORT), '--no-open'],
  {
    cwd: ROOT,
    env: { ...process.env, DSH_HOME: home, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false,
  },
)
const childPid = child.pid
let bootLog = ''
child.stdout.on('data', (d) => { bootLog += d.toString() })
child.stderr.on('data', (d) => { bootLog += d.toString() })

const cleanup = async () => {
  try {
    if (!child.killed && childPid) process.kill(childPid, 'SIGTERM')
  } catch { /* already gone */ }
  await new Promise((r) => setTimeout(r, 500))
  if (!KEEP) await rm(home, { recursive: true, force: true }).catch(() => {})
}

let exitCode = 1
try {
  if (!existsSync(HARNESS_BIN)) throw new Error(`harness CLI not found: ${HARNESS_BIN}`)
  if (!existsSync(REAL_AI_STORE)) console.warn(`warn: ${REAL_AI_STORE} missing — host externals may not resolve`)

  const bootUrl = await waitForBootUrl()

  // auth: the server prints "dsh web: http://…?token=…" — the token URL
  // redirects (cookie set on a hop), so follow redirects and keep the jar.
  const jar = new Map()
  const authedFetch = async (url, init = {}) => {
    let cur = url
    for (let hop = 0; hop < 6; hop++) {
      const headers = { ...(init.headers ?? {}) }
      if (jar.size) headers.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
      const res = await fetch(cur, { redirect: 'manual', ...init, headers })
      for (const c of res.headers.getSetCookie?.() ?? []) {
        const kv = c.split(';')[0]
        const eq = kv.indexOf('=')
        if (eq > 0) jar.set(kv.slice(0, eq), kv.slice(eq + 1))
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        await res.text().catch(() => '')
        if (!loc) break
        cur = new URL(loc, cur).href
        continue
      }
      return { res, html: await res.text() }
    }
    throw new Error(`too many redirects from ${url}`)
  }
  const boot = await authedFetch(bootUrl)
  check('boot HTML served after token redirect', boot.html.length > 1_000, `${boot.html.length} bytes`)
  const headers = jar.size ? { cookie: [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ') } : {}

  // 1. host face: /api/sprue/health → 200
  const { res: healthRes } = await waitForHttp(`http://127.0.0.1:${PORT}/api/sprue/health`, 15_000, headers)
  const healthBody = await healthRes.text().catch(() => '')
  check('GET /api/sprue/health → 200', healthRes.status === 200, `status ${healthRes.status}`)
  let healthJson = null
  try { healthJson = JSON.parse(healthBody) } catch { /* not json */ }
  check('health body is JSON', healthJson !== null, healthBody.slice(0, 80))

  // 2. client face: the boot HTML embeds a per-plugin registry; the
  //    dsh-sprue entry's combo URL must serve lib/client.js
  //    (a direct /lib/client.js 404 is by design — handover L83)
  const sprueUrlMatch = /plugins\/\?\?dsh-sprue\/client\.js[^"'\s>]*/.exec(boot.html)
  check('boot HTML registers the dsh-sprue client combo', sprueUrlMatch !== null, sprueUrlMatch ? sprueUrlMatch[0].slice(0, 70) : 'none found')
  if (sprueUrlMatch) {
    const raw = sprueUrlMatch[0].replace(/&amp;/g, '&')
    const comboUrl = raw.startsWith('http') ? raw : `http://127.0.0.1:${PORT}/${raw.replace(/^\//, '')}`
    const combo = await authedFetch(comboUrl)
    check('sprue combo serves 200', combo.res.status === 200, `status ${combo.res.status}`)
    const hasSprueClient = combo.html.includes('The Sprue')
    check('sprue combo body carries the client', hasSprueClient, `${combo.html.length} bytes`)
  }

  // 3. state route reachable (sanity, no build yet)
  const { res: stateRes } = await waitForHttp(`http://127.0.0.1:${PORT}/api/sprue/state`, 15_000, headers)
  check('GET /api/sprue/state → 200', stateRes.status === 200, `status ${stateRes.status}`)

  exitCode = results.every((r) => r.ok) ? 0 : 1
} catch (err) {
  check('smoke completed', false, err instanceof Error ? err.message : String(err))
  console.error('\n--- boot log tail ---\n' + bootLog.slice(-2_000))
} finally {
  await cleanup()
}

console.log(`\n${exitCode === 0 ? 'SMOKE PASS' : 'SMOKE FAIL'} (child PID ${childPid}${KEEP ? ', temp home kept: ' + home : ', temp home removed'})`)
process.exit(exitCode)