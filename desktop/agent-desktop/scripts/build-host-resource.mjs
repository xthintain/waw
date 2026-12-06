#!/usr/bin/env node
/**
 * Build the host payload that ships inside the desktop installers.
 *
 * Output defaults to `src-tauri/resources/host`, which the release-only
 * `tauri.bundle.conf.json` declares as a bundle resource. The payload is
 * relocatable and carries a pinned Node runtime, so the app runs on a machine
 * with no Node installed and no `~/.local/share/waw/host`.
 *
 * Flags: --out <dir>, --platform <linux|win32>, --arch <x64>,
 *        --node-version (informational; the version is pinned in
 *        host-bundle/node-runtime.mjs).
 *
 * Usage: node scripts/build-host-resource.mjs [--platform linux --arch x64]
 */
import { join, resolve } from 'node:path'
import { clearTargetHost } from './clear-target-host.mjs'
import { desktopRoot, log } from './host-bundle/common.mjs'
import { NODE_VERSION } from './host-bundle/node-runtime.mjs'
import { packHostBundle } from './host-bundle/pack.mjs'

const args = process.argv.slice(2)
const value = (flag) => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

const outDir = resolve(value('--out') ?? join(desktopRoot, 'src-tauri/resources/host'))
const platform = value('--platform') ?? process.platform
const arch = value('--arch') ?? process.arch

// A previous release build left a copy next to the binary. `tauri:build:bin`
// has no resources in its config, so the copy would go stale and a no-bundle
// binary would keep preferring it over the user-installed bundle.
clearTargetHost()

log(`building installer host payload for ${platform}-${arch} (node ${NODE_VERSION})`)
const started = Date.now()
const stats = await packHostBundle({ mode: 'installer', outDir, platform, arch })
log(`done in ${((Date.now() - started) / 1000).toFixed(1)}s — ${stats.files} files`)
