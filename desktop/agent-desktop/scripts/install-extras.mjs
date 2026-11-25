#!/usr/bin/env node
/**
 * Build and install the desktop's out-of-bundle runtime artifacts.
 *
 * The installed app runs its host from `~/.local/share/waw/host`, where the
 * repository layout no longer exists. Three things the host loads at runtime
 * are therefore kept OUTSIDE the app bundle and rebuilt here:
 *
 *   <extras>/plugins/*.mjs         desktop plugin files + their .mjs helpers
 *   <extras>/bin/bdy-core          project-timeline kernel (Go)
 *   <extras>/bin/waw-remote-agent  remote-workspace agent (Go)
 *
 * Keeping them separate means a rebuilt binary does not require repackaging the
 * app, and reinstalling the app does not throw the binaries away. Resolution
 * order in the host is: checkout first (so `pnpm dev` uses current sources),
 * then `$WAW_EXTRAS_DIR` (default `~/.local/share/waw/extras`).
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

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = resolve(here, '..')
const repo = resolve(desktopRoot, '../..')
// Windows resolves `pnpm` to `pnpm.cmd`; execFileSync cannot run a .cmd shim
// without a shell, so name it explicitly there.
const pnpm = process.env.PNPM ?? (process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm')
const win = process.platform === 'win32'

const dataHome =
  process.env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share')
const extrasDir = resolve(
  process.env.WAW_EXTRAS_DIR?.trim() || join(dataHome, 'waw', 'extras'),
)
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
]

function exeName(name) {
  return win ? `${name}.exe` : name
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function build(target) {
  execFileSync(pnpm, ['run', target.build], {
    cwd: repo,
    stdio: 'inherit',
    env: { ...process.env, CI: 'true' },
  })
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

const pluginsSrc = join(desktopRoot, 'src', 'plugins')
const pluginFiles = readdirSync(pluginsSrc)
  .filter((file) => file.endsWith('.mjs'))
  .sort()
for (const file of pluginFiles) {
  cpSync(join(pluginsSrc, file), join(stagingDir, 'plugins', file))
}

/**
 * The wallpaper plugin is a drop-in bundle, not a loose `src/plugins/*.mjs`: its
 * entry lives in `src/plugins/wallpaper/` and esbuild inlines every helper plus
 * the photo assets into one self-contained file. Build it here so a fresh
 * install ships a working wallpaper plugin without a Tauri rebuild — the whole
 * point of the drop-in layout. A failure is reported, not fatal: the rest of the
 * extras are still worth installing.
 */
const dropinOut = join(desktopRoot, 'dist-dropin', 'wallpaper.plugin.mjs')
try {
  execFileSync(process.execPath, [join(desktopRoot, 'scripts', 'build-wallpaper-dropin.mjs')], {
    stdio: 'inherit',
  })
  if (existsSync(dropinOut)) {
    cpSync(dropinOut, join(stagingDir, 'plugins', 'wallpaper.plugin.mjs'))
    pluginFiles.push('wallpaper.plugin.mjs')
  }
} catch (err) {
  process.stderr.write(
    `[extras] warning: wallpaper drop-in build failed (${err instanceof Error ? err.message : String(err)}); ` +
      'the wallpaper plugin will be missing until you run scripts/build-wallpaper-dropin.mjs\n',
  )
}

const binaries = []
for (const target of NATIVE) {
  const exe = exeName(target.name)
  const source = join(target.dir, 'dist', exe)
  if (!existsSync(source)) {
    process.stderr.write(
      `[extras] warning: ${target.name} not built at ${source}; skipping it\n`,
    )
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
  rmSync(extrasDir, { recursive: true, force: true })
  renameSync(stagingDir, extrasDir)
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

function relativeToRepo(path) {
  // `repo` is resolved, so it uses backslashes on Windows; comparing against
  // `repo + '/'` silently fell through to an absolute manifest path there.
  const rel = relative(repo, path)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path
}
