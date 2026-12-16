#!/usr/bin/env node
/**
 * Boxed sidecar runtime bootstrap (H4).
 *
 * Installs bpy + sand3d into $DSH_HOME/sprue/runtime/ (or sidecar/venv/ with
 * --local) using `uv` when available, falling back to `python3 -m venv`.
 * Keeps the npm package tiny (~14 KB of .py scripts) while eliminating manual
 * venv setup on fresh machines.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')
const reqFile = join(repoRoot, 'sidecar', 'requirements.txt')
const useLocal = process.argv.includes('--local')
const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
const targetDir = useLocal ? join(repoRoot, 'sidecar', 'venv') : join(dshHome, 'sprue', 'runtime')
const pyBin = join(targetDir, process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python')

function hasBin(bin) {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

if (!existsSync(reqFile)) {
  console.error(`[dsh-sprue] missing ${reqFile}`)
  process.exit(1)
}

console.log(`[dsh-sprue] installing sidecar runtime into ${targetDir}`)
if (hasBin('uv')) {
  execFileSync('uv', ['venv', '--python', '3.13', targetDir], { stdio: 'inherit' })
  execFileSync('uv', ['pip', 'install', '--python', pyBin, '-r', reqFile], { stdio: 'inherit' })
} else {
  const py = hasBin('python3.13') ? 'python3.13' : 'python3'
  execFileSync(py, ['-m', 'venv', targetDir], { stdio: 'inherit' })
  const pipBin = join(dirname(pyBin), process.platform === 'win32' ? 'pip.exe' : 'pip')
  execFileSync(pipBin, ['install', '-r', reqFile], { stdio: 'inherit' })
}

console.log(`[dsh-sprue] sidecar runtime ready: ${pyBin}`)
