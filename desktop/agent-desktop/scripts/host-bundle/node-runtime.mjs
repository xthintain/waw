/**
 * Fetch and stage the Node runtime shipped inside the installer bundle.
 *
 * The host is a Node program (`node:sqlite`, `tui/package.json` engines
 * `>=22.13`, `tui/src/host/node-version.ts` accepts `>=24` / `>=22.13` /
 * `>=23.4`). Distro Node is frequently older than that, so the installer
 * carries its own. Only the official linux-x64 / win-x64 archives are supported
 * here; anything else fails loudly instead of shipping a broken bundle.
 */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { desktopRoot, ensureDir, log } from './common.mjs'

/** Pinned Node LTS. Bump together with both hashes below. */
export const NODE_VERSION = '24.23.0'

const SHA256 = {
  'linux-x64': '2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369',
  'win32-x64': '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772',
}

/** `platform-arch` → [official archive suffix, file extension]. */
const ARCHIVE = {
  'linux-x64': ['linux-x64', 'tar.xz'],
  'win32-x64': ['win-x64', 'zip'],
}

const MIRROR = 'https://npmmirror.com/mirrors/node'

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

async function download(url, target) {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`download failed (${response.status}) ${url}`)
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  writeFileSync(target, bytes)
  return bytes.length
}

function extract(archive, extension, into) {
  if (extension === 'tar.xz') {
    execFileSync('tar', ['-xJf', archive, '-C', into], { stdio: 'inherit' })
    return
  }
  // Windows 10/11 ships bsdtar as System32\tar.exe; Git Bash's GNU tar cannot
  // read zip files, and PowerShell is the fallback for older systems.
  const systemTar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  if (existsSync(systemTar)) {
    execFileSync(systemTar, ['-xf', archive, '-C', into], { stdio: 'inherit' })
    return
  }
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${into}' -Force`,
    ],
    { stdio: 'inherit' },
  )
}

function validate(binary) {
  const version = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim()
  if (!version.includes(NODE_VERSION)) {
    throw new Error(`bundled node reports ${version}, expected ${NODE_VERSION}`)
  }
  execFileSync(binary, ['--input-type=module', '-e', "await import('node:sqlite')"], {
    stdio: 'pipe',
  })
  return version
}

/**
 * Stage `<bundle>/node/{bin/node|node.exe, LICENSE, NODE_VERSION}` and return a
 * description of what was installed.
 */
export async function stageNodeRuntime({ bundleDir, platform, arch }) {
  const key = `${platform}-${arch}`
  const archiveSpec = ARCHIVE[key]
  if (!archiveSpec) {
    throw new Error(`no bundled Node for ${key}; supported: ${Object.keys(ARCHIVE).join(', ')}`)
  }
  const [archiveKey, extension] = archiveSpec
  const version = `v${NODE_VERSION}`
  const archiveName = `node-${version}-${archiveKey}.${extension}`
  const cacheDir = process.env.WAW_NODE_CACHE?.trim() || join(desktopRoot, '.node-cache')
  ensureDir(cacheDir)
  const archive = join(cacheDir, archiveName)

  log(`node ${version} (${key})`)
  if (!existsSync(archive)) {
    const url = `${MIRROR}/${version}/${archiveName}`
    log(`downloading ${url}`)
    const size = await download(url, archive)
    log(`downloaded ${(size / 1024 / 1024).toFixed(1)} MiB -> ${archive}`)
  }
  const actual = sha256(archive)
  if (actual !== SHA256[key]) {
    rmSync(archive, { force: true })
    throw new Error(`sha256 mismatch for ${archiveName}: ${actual}`)
  }

  const work = mkdtempSync(join(tmpdir(), 'waw-node-'))
  try {
    extract(archive, extension, work)
    const root = join(work, `node-${version}-${archiveKey}`)
    const nodeDir = join(bundleDir, 'node')
    ensureDir(nodeDir)
    const binarySource = platform === 'win32' ? join(root, 'node.exe') : join(root, 'bin', 'node')
    const binaryTarget =
      platform === 'win32' ? join(nodeDir, 'node.exe') : join(nodeDir, 'bin', 'node')
    mkdirSync(dirname(binaryTarget), { recursive: true })
    copyFileSync(binarySource, binaryTarget)
    if (platform !== 'win32') chmodSync(binaryTarget, 0o755)
    copyFileSync(join(root, 'LICENSE'), join(nodeDir, 'LICENSE'))
    writeFileSync(join(nodeDir, 'NODE_VERSION'), `${version}\n`)
    const reported = validate(binaryTarget)
    log(`bundled node ${reported} -> ${binaryTarget}`)
    return { version: NODE_VERSION, platform, arch, binary: binaryTarget }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
