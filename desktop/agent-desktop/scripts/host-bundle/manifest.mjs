/**
 * Stage the host tree (compiled output, assets, package.json) and the vendored
 * `@waw/*` packages for one bundle mode.
 */
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  VENDORED,
  manifestOf,
  tuiDir,
  vendorManifest,
  vendorName,
  writeManifest,
} from './common.mjs'

/**
 * `dist`, `skills` and `templates` plus the bundle-root manifest.
 *
 * The manifest must be named `@waw/tui`: `resolveBuiltinSkillsSource()` walks up
 * to that package and returns `<root>/skills`. `templates/spec-kit` is what
 * `spec::create` reads; without it the bundle wrote an empty spec.
 */
export function stageHostTree(dir, mode) {
  const tui = manifestOf(tuiDir)
  cpSync(join(tuiDir, 'dist'), join(dir, 'dist'), { recursive: true })
  cpSync(join(tuiDir, 'skills'), join(dir, 'skills'), { recursive: true })
  const templates = join(tuiDir, 'templates')
  if (!existsSync(templates)) {
    throw new Error('tui/templates is missing — the bundle would ship no spec templates')
  }
  cpSync(templates, join(dir, 'templates'), { recursive: true })

  const dependencies = Object.fromEntries(
    Object.entries(tui.dependencies ?? {}).filter(
      ([dep]) => dep !== 'tsx' && !dep.startsWith('@waw/'),
    ),
  )
  if (mode === 'user') {
    // The user bundle installs its dependencies in place; keep the workspace
    // packages reachable through `vendor/`.
    for (const pkg of VENDORED) {
      dependencies[pkg.name] = `file:./vendor/${vendorName(pkg.name)}`
    }
  }
  writeManifest(dir, {
    name: tui.name,
    version: tui.version,
    description: tui.description,
    type: 'module',
    engines: tui.engines,
    // The compiled entry: no tsx, no source tree, no `.ts` loader at runtime.
    scripts: { host: 'node dist/host/http-host-entry.js' },
    dependencies,
  })
}

/**
 * Stage the vendored workspace packages.
 *
 * - `user`: `<bundle>/vendor/<name>` (the bundle manifest points at it with
 *   `file:`); `pnpm install` links them.
 * - `installer`: after the dependency install, into `<bundle>/node_modules/@waw/<name>`
 *   as REAL directories. `pnpm install --prod` would prune undeclared packages,
 *   so this must run after it; Node resolves `@waw/*` from the top level.
 */
export function stageVendored(dir, mode) {
  for (const pkg of VENDORED) {
    const target =
      mode === 'user'
        ? join(dir, 'vendor', vendorName(pkg.name))
        : join(dir, 'node_modules', ...pkg.name.split('/'))
    if (!existsSync(join(pkg.dir, 'dist'))) {
      throw new Error(`${pkg.name} has no dist/ after build`)
    }
    mkdirSync(target, { recursive: true })
    cpSync(join(pkg.dir, 'dist'), join(target, 'dist'), { recursive: true })
    writeManifest(target, vendorManifest(pkg, mode === 'user' ? 'link' : 'flat'))
  }
}
