/**
 * A plugin installed the way a user installs one — a file in the config
 * directory — must reach the RUNNING app.
 *
 * Everything else about plugins is covered a layer down (the loader, the hub,
 * the registry). What this pins is the wire between them: the App scans
 * `<configDir>/plugins/`, mounts what it finds, and the result is on screen. A
 * plugin system that works in every unit and never loads in the CLI is the exact
 * failure the whole design is meant to prevent.
 *
 * `TUI_CONFIG_DIR` is re-pointed at a tilde-free directory here on purpose: the
 * global isolation uses `os.tmpdir()`, which on this machine is the 8.3 path
 * `C:\Users\ADMINI~1\...`, and `%7E` breaks the bundler's dynamic-import handler
 * (see the note in plugin-loader.test.ts). A plugin dir is a real filesystem
 * path, so it is worth testing through one that is spelled normally.
 */
import { copyFileSync, mkdirSync, writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { App } from '../src/app.js'
import { mountInWindow } from './render-real.js'

/** A config dir with `files` installed as plugins, under a normal-looking path. */
function configWith(files: Record<string, string>): string {
  const root = join(process.cwd(), 'node_modules', '.waw-plugins-app')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'cfg-'))
  mkdirSync(join(dir, 'plugins'), { recursive: true })
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, 'plugins', name), body)
  return dir
}

/** Poll the rendered frame until `needle` appears. */
async function waitFrame(rows: () => string[], needle: string, ms = 3000): Promise<string> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const frame = rows().join('\n')
    if (frame.includes(needle)) return frame
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`never painted: ${needle}\n---\n${rows().join('\n')}`)
}

describe('a plugin installed in the config directory', () => {
  it('mounts into the running app, docked as a pane', async () => {
    // The shipped example, verbatim: if this stops working, the README is wrong.
    const dir = configWith({})
    copyFileSync(
      join(process.cwd(), 'plugins-examples', 'layout-showcase.plugin.mjs'),
      join(dir, 'plugins', 'layout-showcase.plugin.mjs'),
    )
    process.env.TUI_CONFIG_DIR = dir

    const t = await mountInWindow(120, 34, createElement(App))
    const frame = await waitFrame(t.rows, 'layout-showcase')
    t.unmount()

    expect(frame).toContain('layout-showcase')
    // It claims three slots; the panel is the one that docks, and the lifecycle
    // it reports is drawn by the host rather than assumed.
    expect(frame).toMatch(/\[(boot|active)\]/)
  })

  it('reports a plugin that fails, in the transcript, instead of swallowing it', async () => {
    // Silence here would make "my plugin does nothing" unfalsifiable.
    const dir = configWith({ 'broken.plugin.mjs': 'throw new Error("missing dependency")' })
    process.env.TUI_CONFIG_DIR = dir

    const t = await mountInWindow(120, 34, createElement(App))
    const frame = await waitFrame(t.rows, 'broken.plugin.mjs')
    t.unmount()

    expect(frame).toMatch(/broken\.plugin\.mjs failed/)
    expect(frame).toContain('missing dependency')
  })
})
