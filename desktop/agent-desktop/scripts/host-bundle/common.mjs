/**
 * Shared paths and helpers for the TUI host bundle builders.
 *
 * Two artifacts are produced from the same sources:
 *   - `user`      `~/.local/share/waw/host` — the checkout/dev bundle installed
 *                 by `scripts/install-local.sh`; uses the system Node.
 *   - `installer` `src-tauri/resources/host` — shipped inside the OS packages;
 *                 relocatable (no links), carries its own Node runtime.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPnpm } from '../pnpm-run.mjs'

const here = dirname(fileURLToPath(import.meta.url))

export const scriptsDir = resolve(here, '..')
export const desktopRoot = resolve(scriptsDir, '..')
export const repo = resolve(desktopRoot, '../..')
export const tuiDir = join(repo, 'tui')

/** Workspace packages the host imports at runtime. */
export const VENDORED = [
  { name: '@waw/shared-types', dir: join(repo, 'packages/shared-types') },
  { name: '@waw/plan-core', dir: join(repo, 'packages/plan-core') },
  { name: '@waw/llm-compat', dir: join(repo, 'packages/llm-compat') },
]

export function log(message) {
  process.stdout.write(`[host-bundle] ${message}\n`)
}

export function manifestOf(dir) {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
}

export function writeManifest(dir, manifest) {
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
}

/** `@waw/llm-compat` → `llm-compat` (the directory name under `vendor/`). */
export function vendorName(name) {
  return name.replace(/^@[^/]+\//, '')
}

export function hostVersion() {
  return manifestOf(tuiDir).version
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

export function removeDir(dir) {
  rmSync(dir, { recursive: true, force: true })
}

/** Copy a tree, following links so the destination holds real files. */
export function copyTree(src, dst) {
  cpSync(src, dst, { recursive: true, dereference: true })
}

/** File and byte totals, without following links (the tree must not have any). */
export function treeStats(dir) {
  let files = 0
  let bytes = 0
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(path)
      } else {
        files += 1
        bytes += statSync(path).size
      }
    }
  }
  return { files, bytes }
}

export function formatBytes(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GiB`
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
  return `${(bytes / 1024).toFixed(1)} KiB`
}

/** Build everything the host imports. Only `dist` ships, but it must exist. */
export function buildWorkspacePackages() {
  for (const name of [...VENDORED.map((pkg) => pkg.name), '@waw/tui']) {
    runPnpm(['--filter', name, 'build'], { cwd: repo })
  }
}

/**
 * Trimmed manifest for a vendored workspace package.
 *
 * `link` keeps the `file:` pointers used by the user bundle (`pnpm install` in
 * place resolves them). `flat` drops them: the installer bundle copies the
 * packages into `node_modules/@waw/*` after install, so nothing may try to
 * install them again.
 */
export function vendorManifest(pkg, mode) {
  const manifest = manifestOf(pkg.dir)
  const dependencies = Object.fromEntries(
    Object.entries(manifest.dependencies ?? {})
      .filter(([dep]) => !dep.startsWith('@waw/'))
      .map(([dep, spec]) => [dep, spec]),
  )
  if (mode === 'link') {
    for (const sibling of VENDORED) {
      const declared = manifest.dependencies?.[sibling.name]
      if (declared !== undefined) {
        dependencies[sibling.name] = `file:../${vendorName(sibling.name)}`
      }
    }
  }
  return {
    name: manifest.name,
    version: manifest.version,
    ...(manifest.type ? { type: manifest.type } : {}),
    main: manifest.main ?? './dist/index.js',
    ...(manifest.exports ? { exports: manifest.exports } : {}),
    dependencies,
  }
}

export function assertFile(path, message) {
  if (!existsSync(path)) throw new Error(message ?? `missing ${path}`)
}
