#!/usr/bin/env node
/**
 * Build and install the desktop's out-of-bundle runtime artifacts.
 *
 * The installed app runs its host from `~/.local/share/waw/host`, where the
 * repository layout no longer exists. The native binaries the host spawns are
 * therefore kept OUTSIDE the app bundle and rebuilt here:
 *
 *   <extras>/bin/bdy-core          project-timeline kernel (Go)
 *   <extras>/bin/waw-remote-agent  remote-workspace agent (Go)
 *
 * Keeping them separate means a rebuilt binary does not require repackaging the
 * app, and reinstalling the app does not throw the binaries away. Resolution
 * order in the host is: checkout first (so `pnpm dev` uses current sources),
 * then `$WAW_EXTRAS_DIR` (default `~/.local/share/waw/extras`).
 *
 * No desktop plugin ships either way — see the plugin section below.
 *
 * Usage:
 *   node scripts/install-extras.mjs
 *   WAW_SKIP_BUILD=1 node scripts/install-extras.mjs   # install existing dist/
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPnpm } from './pnpm-run.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = resolve(here, '..')
const repo = resolve(desktopRoot, '../..')
const win = process.platform === 'win32'

const dataHome = process.env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share')
const extrasDir = resolve(process.env.WAW_EXTRAS_DIR?.trim() || join(dataHome, 'waw', 'extras'))
const stagingDir = `${extrasDir}.staging`

const NATIVE = [
  {
    name: 'bdy-core',
    dir: join(repo, 'native', 'bdy-core'),
    build: win ? 'build:bdy-core:win' : 'build:bdy-core',
  },
  {
    name: 'waw-remote-agent',
    dir: join(repo, 'native', 'waw-remote-agent'),
    build: win ? 'build:remote-agent:win' : 'build:remote-agent',
  },
  {
    name: 'waw-tools',
    dir: join(repo, 'native', 'waw-tools'),
    build: win ? 'build:waw-tools:win' : 'build:waw-tools',
  },
]

function exeName(name) {
  return win ? `${name}.exe` : name
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function build(target) {
  runPnpm(['run', target.build], { cwd: repo })
}

function commit() {
  try {
    return execFileSync('git', ['-C', repo, 'rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
    }).trim()
  } catch {
    return 'unknown'
  }
}

/**
 * Atomically replace `extrasDir` with `stagingDir`.
 *
 * The old tree is renamed to a sibling backup first (an atomic operation that
 * either succeeds or leaves the old tree in place), then the staging tree is
 * renamed into place. If the second rename fails — e.g. a running executable
 * on Windows holds the directory open — the backup is renamed back so the
 * installed extras never end up missing or half-swapped.
 *
 * Exported for tests; `opts` allows injecting a filesystem facade.
 */
export function replaceExtrasDir(extrasDir, stagingDir, opts = {}) {
  const fs = opts.fs ?? {
    existsSync,
    renameSync,
    rmSync,
  }
  const pid = opts.pid ?? process.pid
  const stamp = opts.stamp ?? Date.now()
  const backupDir = `${extrasDir}.bak-${pid}-${stamp}`
  const hadExisting = fs.existsSync(extrasDir)
  if (hadExisting) {
    // If this fails (directory locked), the old tree is still intact and the
    // staging tree is still present; surface the error as-is.
    fs.renameSync(extrasDir, backupDir)
  }
  try {
    fs.renameSync(stagingDir, extrasDir)
  } catch (error) {
    if (hadExisting) {
      try {
        fs.renameSync(backupDir, extrasDir)
      } catch {
        // Keep the backup path in the error context so the user can recover.
        const wrapped = new Error(
          `${error instanceof Error ? error.message : String(error)} (old extras preserved at ${backupDir})`,
        )
        throw wrapped
      }
    }
    throw error
  }
  if (hadExisting) {
    try {
      fs.rmSync(backupDir, { recursive: true, force: true })
    } catch {
      // Best effort: the new tree is already live; a stale backup is harmless.
    }
  }
  return { backupDir, hadExisting }
}

function relativeToRepo(path) {
  // `repo` is resolved, so it uses backslashes on Windows; comparing against
  // `repo + '/'` silently fell through to an absolute manifest path there.
  const rel = relative(repo, path)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path
}

function main() {
  // ---- build ---------------------------------------------------------------
  if (process.env.WAW_SKIP_BUILD === '1') {
    process.stderr.write('[extras] WAW_SKIP_BUILD=1: installing current dist/ binaries\n')
  } else {
    for (const target of NATIVE) build(target)
  }

  // ---- stage ---------------------------------------------------------------
  rmSync(stagingDir, { recursive: true, force: true })
  mkdirSync(join(stagingDir, 'plugins'), { recursive: true })
  mkdirSync(join(stagingDir, 'bin'), { recursive: true })

  /**
   * No desktop plugins ship with the app.
   *
   * `remote-agent` (repo remote workspaces) and `wallpaper` (theme studio) are
   * optional: they are visible capabilities with their own settings sections, so
   * installing them unconditionally put rows in 设置 → 插件 that the user never
   * asked for. The app now starts with none; to enable one, put its
   * `<name>.plugin.mjs` (plus its helper `.mjs` siblings) in
   * `~/.waw/tui/plugins/` — or, for wallpaper, run
   * `node scripts/build-wallpaper-dropin.mjs --install`.
   */
  const pluginFiles = []

  const binaries = []
  for (const target of NATIVE) {
    const exe = exeName(target.name)
    const source = join(target.dir, 'dist', exe)
    if (!existsSync(source)) {
      process.stderr.write(`[extras] warning: ${target.name} not built at ${source}; skipping it\n`)
      continue
    }
    const dest = join(stagingDir, 'bin', exe)
    cpSync(source, dest)
    if (!win) chmodSync(dest, 0o755)
    binaries.push({
      name: exe,
      source: relativeToRepo(source),
      sha256: sha256(dest),
    })
  }

  /**
   * Builds for OTHER targets (a Windows remote, another Linux arch) are uploaded
   * by the SSH bridge, not run here — the bridge picks one by the OS/arch it
   * probes. build.sh emits them as `waw-remote-agent-<goos>-<goarch>[.exe]`; stage
   * every such file that exists. A checkout built with a narrower
   * WAW_REMOTE_TARGETS simply has fewer of them.
   */
  const remoteDist = join(repo, 'native', 'waw-remote-agent', 'dist')
  if (existsSync(remoteDist)) {
    for (const file of readdirSync(remoteDist).sort()) {
      if (!/^waw-remote-agent-[a-z0-9]+-[a-z0-9]+(\.exe)?$/.test(file)) continue
      if (binaries.some((b) => b.name === file)) continue
      const source = join(remoteDist, file)
      const dest = join(stagingDir, 'bin', file)
      cpSync(source, dest)
      if (!file.endsWith('.exe')) chmodSync(dest, 0o755)
      binaries.push({
        name: file,
        source: relativeToRepo(source),
        sha256: sha256(dest),
      })
    }
  }

  if (binaries.length === 0) {
    process.stderr.write(
      '[extras] warning: no native binaries staged; the timeline and remote workspaces stay unavailable\n',
    )
  }

  const manifest = {
    schema: 'waw-extras/1',
    builtAt: new Date().toISOString(),
    commit: commit(),
    plugins: { dir: 'plugins', files: pluginFiles },
    binaries,
  }
  writeFileSync(join(stagingDir, 'extras.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  // ---- install -------------------------------------------------------------
  // Replace the directory as a whole so a half-written extras tree never exists.
  // On Windows a running .exe cannot be replaced; fail loudly instead of leaving
  // a mix of old and new artifacts.
  try {
    replaceExtrasDir(extrasDir, stagingDir)
  } catch (err) {
    process.stderr.write(
      `[extras] could not replace ${extrasDir}: ${err instanceof Error ? err.message : String(err)}\n` +
        (win ? '[extras] close the app and retry (a running binary cannot be replaced)\n' : ''),
    )
    process.exit(1)
  }

  console.log(`extras:    ${extrasDir}`)
  console.log(`plugins:   ${pluginFiles.length} file(s)`)
  for (const binary of binaries) {
    console.log(`binary:    bin/${binary.name} sha256 ${binary.sha256.slice(0, 12)}`)
  }
  console.log(`manifest:  ${join(extrasDir, 'extras.json')}`)
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : ''
if (invokedPath && invokedPath === resolve(fileURLToPath(import.meta.url))) {
  main()
}
