#!/usr/bin/env node
/**
 * Pack the TUI host into a self-contained directory.
 *
 * `WAW` used to be a shell that could only breathe next to this repository: the
 * supervisor looked for `tui/src/host/http-host-entry.ts` and the `tsx` loader
 * inside the checkout. Copying the binary to another machine, moving the repo or
 * deleting `node_modules` left a window with no backend and no explanation.
 *
 * This script produces a directory that needs neither the repo nor `tsx`:
 *
 *   <out>/package.json                 rewritten manifest (compiled entry)
 *   <out>/dist/                        `tsc` output of `tui`
 *   <out>/skills/                      the shipped skill books (`tui/skills`)
 *   <out>/node_modules/                production dependencies (real files)
 *   <out>/vendor/{shared-types,plan-core,llm-compat}/  built workspace packages
 *   <out>/host-bundle.json             version stamp used by install-local.sh
 *
 * Default target: `~/.local/share/waw/host` (the supervisor's first choice).
 * The build happens in a sibling staging directory and is renamed into place,
 * so a failed pack never destroys a working bundle.
 *
 * Usage: node scripts/pack-tui-host.mjs [out-dir]
 */
import { execFileSync, spawn } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPnpm } from './pnpm-run.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = resolve(here, '..')
const repo = resolve(desktopRoot, '../..')
const outDir = resolve(process.argv[2] ?? join(homedir(), '.local/share/waw/host'))
const stagingDir = `${outDir}.staging`

/** Workspace packages the host imports at runtime. */
const VENDORED = [
  { name: '@waw/shared-types', dir: join(repo, 'packages/shared-types') },
  { name: '@waw/plan-core', dir: join(repo, 'packages/plan-core') },
  { name: '@waw/llm-compat', dir: join(repo, 'packages/llm-compat') },
]

function run(args, cwd) {
  runPnpm(args, { cwd })
}

function manifestOf(dir) {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
}

function vendorName(name) {
  // `@waw/llm-compat` → `llm-compat` (the directory name in `vendor/`).
  return name.replace(/^@[^/]+\//, '')
}

function writeManifest(dir, manifest) {
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
}

// 1. Build everything the host imports. Only `dist` ships, but it must exist.
for (const name of ['@waw/shared-types', '@waw/plan-core', '@waw/llm-compat', '@waw/tui']) {
  run(['--filter', name, 'build'], repo)
}

// 2. Stage the bundle beside its target (same filesystem → atomic rename).
rmSync(stagingDir, { recursive: true, force: true })
mkdirSync(stagingDir, { recursive: true })
const vendorRoot = join(stagingDir, 'vendor')
mkdirSync(vendorRoot, { recursive: true })

for (const pkg of VENDORED) {
  const target = join(vendorRoot, vendorName(pkg.name))
  const manifest = manifestOf(pkg.dir)
  if (!existsSync(join(pkg.dir, 'dist'))) {
    throw new Error(`${pkg.name} has no dist/ after build`)
  }
  mkdirSync(target, { recursive: true })
  cpSync(join(pkg.dir, 'dist'), join(target, 'dist'), { recursive: true })
  const shipped = {
    name: manifest.name,
    version: manifest.version,
    ...(manifest.type ? { type: manifest.type } : {}),
    main: manifest.main ?? './dist/index.js',
    ...(manifest.exports ? { exports: manifest.exports } : {}),
    dependencies: Object.fromEntries(
      Object.entries(manifest.dependencies ?? {}).map(([dep, spec]) => [
        dep,
        spec.startsWith('workspace:')
          ? `file:../${vendorName(dep)}`
          : spec,
      ]),
    ),
  }
  writeManifest(target, shipped)
}

// 3. The host manifest: production deps only, workspace deps pointed at vendor/.
const tuiDir = join(repo, 'tui')
const tuiManifest = manifestOf(tuiDir)
cpSync(join(tuiDir, 'dist'), join(stagingDir, 'dist'), { recursive: true })
// `tsc` copies no assets, and the shipped skill books ARE assets. Without them a
// fresh install has no builtin skills, the "内置 Skill" page is empty, and
// "恢复默认" has no shipped copy to fall back to. `resolveBuiltinSkillsSource()`
// finds this directory by walking up to the package root.
const skillsSrc = join(tuiDir, 'skills')
if (!existsSync(skillsSrc)) {
  throw new Error('tui/skills is missing — the bundle would ship no builtin skill books')
}
cpSync(skillsSrc, join(stagingDir, 'skills'), { recursive: true })
const hostManifest = {
  name: tuiManifest.name,
  version: tuiManifest.version,
  description: tuiManifest.description,
  type: 'module',
  engines: tuiManifest.engines,
  // The compiled entry: no tsx, no source tree, no `.ts` loader at runtime.
  scripts: { host: 'node dist/host/http-host-entry.js' },
  // `tsx` exists for the dev workflow (`pnpm host`), not for the compiled
  // entry. Shipping it would pull esbuild — a build script this bundle does not
  // need — and the whole point is plain `node`.
  dependencies: Object.fromEntries([
    // `plan-core` imports `@waw/shared-types`; a `file:` directory dependency
    // links the package but does not install ITS dependencies, so the shared
    // contract package is declared at the top level too. Node then finds it by
    // walking up from `vendor/plan-core/dist/`.
    ...VENDORED.map((pkg) => [pkg.name, `file:./vendor/${vendorName(pkg.name)}`]),
    ...Object.entries(tuiManifest.dependencies)
      .filter(([dep]) => dep !== 'tsx' && !dep.startsWith('@waw/'))
      .map(([dep, spec]) => [dep, spec]),
  ]),
}
writeManifest(stagingDir, hostManifest)

// Session state written by a host that ran FROM the bundle.
//
// The bundle used to be the kernel's workspace root, so `.waw/plans` and
// `.waw/goals` accumulated inside it — and every repack deleted them with the
// directory. The host now keeps that state in `<configDir>/workspace`; whatever
// the previous bundle still holds is moved there before the old directory is
// replaced. Existing files win (they are the newer state), so re-running is safe.
const movedState = migrateBundleState(outDir)
if (movedState > 0) {
  process.stdout.write(`[pack-tui-host] migrated ${movedState} session-state file(s) out of the bundle\n`)
}

// 4. Swap the new tree into its final path, then install into THAT path.
//
//    pnpm records absolute targets in the junctions it creates on Windows
//    (`node_modules/@waw/*`, `.pnpm/*`), so installing next to the target and
//    renaming afterwards leaves every link pointing at `...staging`: the host
//    then dies on first start with ERR_MODULE_NOT_FOUND. Installing after the
//    rename also means the smoke test below exercises the layout the supervisor
//    actually loads. The previous bundle is kept aside until the new one passes.
const previousDir = `${outDir}.previous`
const hadPrevious = existsSync(outDir)
if (hadPrevious) {
  rmSync(previousDir, { recursive: true, force: true })
  try {
    renameSync(outDir, previousDir)
  } catch {
    throw new Error(`无法替换 ${outDir}：先退出正在运行的 WAW 再重试`)
  }
}
try {
  renameSync(stagingDir, outDir)

  // Install production dependencies into the bundle (standalone: the directory
  // is outside the pnpm workspace, and --ignore-workspace keeps it that way even
  // on a machine where the bundle happens to sit in one).
  run(['install', '--prod', '--ignore-workspace', '--no-frozen-lockfile'], outDir)

  // 4b. The vendored graph must actually resolve. `plan-core` imports
  //     `@waw/shared-types`, and a `file:` link alone does not install that, so
  //     pin it here instead of discovering it when the user opens a plan.
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "await import('@waw/llm-compat'); await import('@waw/plan-core'); await import('@waw/shared-types')",
    ],
    { cwd: outDir, stdio: 'inherit' },
  )

  // 5. Smoke: start the compiled entry and require a /health answer, then stop it.
  const port = 5300 + (process.pid % 200)
  const configDir = join(outDir, '.smoke-config')
  await smoke(outDir, port, configDir)

  rmSync(configDir, { recursive: true, force: true })
  const stamp = {
    bundle: 'waw-tui-host/1',
    hostVersion: tuiManifest.version,
    node: process.version,
    builtAt: new Date().toISOString(),
  }
  writeFileSync(join(outDir, 'host-bundle.json'), `${JSON.stringify(stamp, null, 2)}\n`)
} catch (error) {
  rmSync(outDir, { recursive: true, force: true })
  if (hadPrevious) {
    renameSync(previousDir, outDir)
  }
  throw error
}
rmSync(previousDir, { recursive: true, force: true })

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
process.stdout.write(`[pack-tui-host] wrote ${outDir}\n`)

async function smoke(dir, port, configDir) {
  mkdirSync(configDir, { recursive: true })
  const child = spawn(process.execPath, ['dist/host/http-host-entry.js'], {
    cwd: dir,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, TUI_CONFIG_DIR: configDir, WAW_TUI_HOST_PORT: String(port) },
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const deadline = Date.now() + 20_000
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`host exited before listening (${child.exitCode}):\n${stderr}`)
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`)
        const body = await res.json()
        if (body?.ok === true && body?.service === 'tui-host') return
      } catch {
        /* not listening yet */
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    throw new Error(`host did not answer /health on :${port} within 20s:\n${stderr}`)
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve()
      }, 3_000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}
