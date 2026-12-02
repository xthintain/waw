/**
 * Build a TUI host bundle.
 *
 * `user` keeps the historical artifact: installed at `~/.local/share/waw/host`,
 * dependency links resolved in place, system Node. `installer` is the payload
 * shipped inside the OS packages: hoisted dependency layout, every link
 * dereferenced, its own Node runtime, and two boot checks (in place and from a
 * copy in another directory).
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runPnpm } from '../pnpm-run.mjs'
import {
  buildWorkspacePackages,
  formatBytes,
  hostVersion,
  log,
  removeDir,
  treeStats,
} from './common.mjs'
import { stageHostTree, stageVendored } from './manifest.mjs'
import { NODE_VERSION, stageNodeRuntime } from './node-runtime.mjs'
import { assertNoLinks, dereferenceTree } from './relocate.mjs'
import { bootProbe, importCheck, relocationSmoke } from './smoke.mjs'

function stamp({ version, mode, node, platform, arch }) {
  return {
    bundle: 'waw-tui-host/1',
    hostVersion: version,
    node,
    ...(platform ? { nodePlatform: `${platform}-${arch}` } : {}),
    layout: mode === 'installer' ? 'hoisted' : 'isolated',
    relocatable: mode === 'installer',
    builtAt: new Date().toISOString(),
  }
}

function writeStamp(dir, data) {
  writeFileSync(join(dir, 'host-bundle.json'), `${JSON.stringify(data, null, 2)}\n`)
}

/** Session state written by an older bundle that ran from this directory. */
function migrateBundleState(bundleDir) {
  const from = join(bundleDir, '.waw')
  if (!existsSync(from)) return 0
  const configDir = process.env.TUI_CONFIG_DIR || join(homedir(), '.waw', 'tui')
  const to = join(configDir, 'workspace', '.waw')
  let moved = 0
  const walk = (src, dst) => {
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const a = join(src, entry.name)
      const b = join(dst, entry.name)
      if (entry.isDirectory()) {
        mkdirSync(b, { recursive: true })
        walk(a, b)
        continue
      }
      if (existsSync(b)) continue
      mkdirSync(dirname(b), { recursive: true })
      copyFileSync(a, b)
      moved += 1
    }
  }
  walk(from, to)
  return moved
}

/**
 * Move `staging` into `outDir`, keeping the old bundle at `<outDir>.previous`
 * until the caller's own checks pass. Returns that path (absent on a fresh
 * install) so a failed pack can put the working bundle back.
 */
export function swapInto(outDir) {
  const staging = `${outDir}.staging`
  const previous = `${outDir}.previous`
  removeDir(previous)
  if (existsSync(outDir)) {
    renameSync(outDir, previous)
  }
  try {
    renameSync(staging, outDir)
  } catch (error) {
    if (existsSync(previous)) renameSync(previous, outDir)
    throw error
  }
  return previous
}

/** Drop a swapped-in bundle that failed its checks and restore the old one. */
export function undoSwap(outDir, previous) {
  removeDir(outDir)
  if (existsSync(previous)) renameSync(previous, outDir)
}

function report(dir) {
  const stats = treeStats(dir)
  log(`wrote ${dir} (${stats.files} files, ${formatBytes(stats.bytes)})`)
  return stats
}

async function packUser({ outDir }) {
  const staging = `${outDir}.staging`
  const version = hostVersion()
  removeDir(staging)
  mkdirSync(staging, { recursive: true })

  stageHostTree(staging, 'user')
  stageVendored(staging, 'user')

  const moved = migrateBundleState(outDir)
  if (moved > 0) {
    log(`migrated ${moved} session-state file(s) out of the bundle`)
  }

  // The previous bundle stays aside until the new one installs *and* boots:
  // a failed repack must never destroy the only working host.
  const previous = swapInto(outDir)
  try {
    log('installing production dependencies')
    runPnpm(['install', '--prod', '--ignore-workspace', '--no-frozen-lockfile'], { cwd: outDir })

    writeStamp(outDir, stamp({ version, mode: 'user', node: process.version }))
    importCheck(process.execPath, outDir)

    const configDir = mkdtempSync(join(tmpdir(), 'waw-smoke-'))
    try {
      await bootProbe({ nodeBin: process.execPath, bundle: outDir, configDir })
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  } catch (error) {
    undoSwap(outDir, previous)
    throw error
  }
  removeDir(previous)
  log('host answered /health')
  return report(outDir)
}

async function packInstaller({ outDir, platform, arch }) {
  const staging = `${outDir}.staging`
  const version = hostVersion()
  removeDir(staging)
  mkdirSync(staging, { recursive: true })

  stageHostTree(staging, 'installer')
  log('installing dependencies (hoisted layout)')
  runPnpm(
    ['install', '--prod', '--ignore-workspace', '--node-linker=hoisted', '--no-frozen-lockfile'],
    { cwd: staging },
  )

  // `pnpm install --prod` prunes undeclared packages, so the vendored workspace
  // packages are materialised after it, as real directories.
  stageVendored(staging, 'installer')
  removeDir(join(staging, 'node_modules', '.bin'))

  const replaced = dereferenceTree(staging)
  if (replaced > 0) log(`dereferenced ${replaced} link(s)`)
  assertNoLinks(staging)

  await stageNodeRuntime({ bundleDir: staging, platform, arch })
  writeStamp(staging, stamp({ version, mode: 'installer', node: NODE_VERSION, platform, arch }))

  const specTemplates = join(staging, 'templates', 'spec-kit')
  if (!readdirSync(specTemplates).some((name) => name.endsWith('.md'))) {
    throw new Error('templates/spec-kit is empty')
  }

  const nodeRelPath = platform === 'win32' ? 'node/node.exe' : 'node/bin/node'
  importCheck(join(staging, nodeRelPath), staging)

  const configDir = mkdtempSync(join(tmpdir(), 'waw-smoke-'))
  try {
    await bootProbe({ nodeBin: join(staging, nodeRelPath), bundle: staging, configDir })
  } finally {
    rmSync(configDir, { recursive: true, force: true })
  }
  log('host answered /health (in place)')

  await relocationSmoke({ bundle: staging, nodeRelPath })
  log('host answered /health from a relocated copy')

  const previous = swapInto(outDir)
  try {
    assertNoLinks(outDir)
  } catch (error) {
    undoSwap(outDir, previous)
    throw error
  }
  removeDir(previous)
  return report(outDir)
}

/**
 * Pack a host bundle.
 *
 * @param {object} options
 * @param {'user'|'installer'} options.mode
 * @param {string} options.outDir
 * @param {NodeJS.Platform} [options.platform]
 * @param {string} [options.arch]
 */
export async function packHostBundle({
  mode,
  outDir,
  platform = process.platform,
  arch = process.arch,
}) {
  if (!outDir) throw new Error('outDir is required')
  buildWorkspacePackages()
  if (mode === 'installer') {
    return packInstaller({ outDir, platform, arch })
  }
  return packUser({ outDir })
}
