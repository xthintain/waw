#!/usr/bin/env node
/**
 * Stage the native sidecars into `src-tauri/resources/bin` for `tauri:build`.
 *
 * The host runs from the bundled `resources/host` tree and needs the native
 * binaries next to it (under the resource dir's `bin/`) so an installer works
 * on a machine without a checkout or `~/.local/share/waw/extras`:
 *
 *   resources/bin/bdy-core[.exe]            project timeline kernel (required)
 *   resources/bin/waw-remote-agent[.exe]    local remote-workspace agent (required)
 *   resources/bin/waw-tools[.exe]           Rust tool sidecar (required)
 *   resources/bin/waw-doc[.exe]             optional, shipped when built
 *   resources/bin/waw-remote-agent-<os>-<arch>[.exe]  cross-target uploads (when built)
 *
 * `tauri.bundle.conf.json` declares `resources/bin/` as a bundle resource.
 * Resolution order in the host stays checkout-first (dev) → resource dir →
 * extras, so this payload only kicks in for installed apps.
 *
 * Build the binaries first (`pnpm build:bdy-core`, `pnpm build:remote-agent`,
 * `pnpm build:waw-tools`, optionally `pnpm build:waw-doc`), or point the
 * matching *_BIN env vars at prebuilt files.
 *
 * Usage:
 *   node scripts/stage-sidecars.mjs
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = resolve(here, '..')
const defaultRepo = resolve(desktopRoot, '../..')

const REQUIRED = [
  { name: 'bdy-core', env: 'BDY_CORE_BIN', build: ['build:bdy-core', 'build:bdy-core:win'] },
  {
    name: 'waw-remote-agent',
    env: 'WAW_REMOTE_AGENT_BIN',
    build: ['build:remote-agent', 'build:remote-agent:win'],
  },
  { name: 'waw-tools', env: 'WAW_TOOLS_BIN', build: ['build:waw-tools', 'build:waw-tools:win'] },
]

const OPTIONAL = [
  { name: 'waw-doc', env: 'WAW_DOC_BIN', build: ['build:waw-doc', 'build:waw-doc:win'] },
]

const CROSS_TARGET = /^waw-remote-agent-[a-z0-9]+-[a-z0-9]+(\.exe)?$/

function exeName(name, platform) {
  return platform === 'win32' ? `${name}.exe` : name
}

function resolveSource(target, { repo, platform, env }) {
  const exe = exeName(target.name, platform)
  const fromEnv = env[target.env]?.trim()
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const dist = join(repo, 'native', target.name, 'dist', exe)
  return existsSync(dist) ? dist : null
}

/**
 * Copy sidecars into `destDir`. Exported for tests with injectable paths/env.
 */
export function stageSidecars(options = {}) {
  const repo = resolve(options.repo ?? defaultRepo)
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const destDir = resolve(options.destDir ?? join(desktopRoot, 'src-tauri', 'resources', 'bin'))
  const log = options.log ?? ((line) => process.stdout.write(`${line}\n`))

  const staged = []
  const missingRequired = []
  rmSync(destDir, { recursive: true, force: true })
  mkdirSync(destDir, { recursive: true })

  for (const target of [...REQUIRED, ...OPTIONAL]) {
    const required = REQUIRED.includes(target)
    const source = resolveSource(target, { repo, platform, env })
    if (!source) {
      if (required) {
        const command = `${platform === 'win32' ? 'pnpm' : 'pnpm'} ${target.build[platform === 'win32' ? 1 : 0]}`
        missingRequired.push(
          `${target.name} (expected ${join(repo, 'native', target.name, 'dist', exeName(target.name, platform))}; build: ${command})`,
        )
      } else {
        log(`stage-sidecars: optional ${target.name} not built; skipping`)
      }
      continue
    }
    const exe = exeName(target.name, platform)
    const dest = join(destDir, exe)
    cpSync(source, dest)
    if (!exe.endsWith('.exe')) chmodSync(dest, 0o755)
    staged.push({ name: exe, source, required })
  }

  if (missingRequired.length > 0) {
    throw new Error(`missing required native sidecar(s):\n  - ${missingRequired.join('\n  - ')}`)
  }

  // Cross-target remote agent builds are uploaded by the SSH bridge and
  // selected by the probed remote OS/arch. Stage whatever exists.
  const remoteDist = join(repo, 'native', 'waw-remote-agent', 'dist')
  if (existsSync(remoteDist)) {
    for (const file of readdirSync(remoteDist).sort()) {
      if (!CROSS_TARGET.test(file)) continue
      const dest = join(destDir, file)
      if (existsSync(dest)) continue
      cpSync(join(remoteDist, file), dest)
      if (!file.endsWith('.exe')) chmodSync(dest, 0o755)
      staged.push({ name: file, source: join(remoteDist, file), required: false })
    }
  }

  return { destDir, files: staged }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : ''
if (invokedPath && invokedPath === resolve(fileURLToPath(import.meta.url))) {
  try {
    const result = stageSidecars()
    for (const file of result.files) {
      console.log(`stage-sidecars: ${file.name} <- ${file.source}`)
    }
    console.log(`stage-sidecars: wrote ${result.files.length} file(s) to ${result.destDir}`)
  } catch (error) {
    console.error(`stage-sidecars: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
