#!/usr/bin/env node
// Drop host payloads that a previous `tauri:build` copied next to the binary.
//
// `tauri build` with `tauri.bundle.conf.json` copies `resources/host/` into
// `target/<profile>/resources/host`. `tauri:build:bin` declares no resources,
// so that copy survives and a no-bundle binary — whose `resource_dir()` is the
// cargo output directory — would keep spawning the stale payload instead of
// the user bundle or the checkout. Clear it before every no-bundle build.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopRoot, log, removeDir } from './host-bundle/common.mjs'

export function clearTargetHost() {
  let removed = 0
  for (const profile of ['release', 'debug']) {
    const dir = join(desktopRoot, 'src-tauri/target', profile, 'resources/host')
    if (!existsSync(dir)) continue
    removeDir(dir)
    removed += 1
  }
  return removed
}

const invokedDirectly =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]

if (invokedDirectly) {
  const removed = clearTargetHost()
  log(
    removed > 0
      ? `cleared ${removed} stale target host payload(s)`
      : 'no stale target host payload',
  )
}
