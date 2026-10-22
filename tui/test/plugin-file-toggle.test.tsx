/**
 * Switching a UI plugin off — the whole loop, through the running app.
 *
 * The reducer's half and the loader's half are pinned separately
 * (`plugin-registry-keys.test.ts`, `plugin-loader.test.ts`). What neither can
 * show is that the two are actually wired to each other, because the wiring runs
 * through the App: the App owns the LOADER, the registry records the intent, and
 * the config file is the third party that has to agree. A feature split three ways
 * is a feature that can be complete in every part and absent in the whole.
 *
 * So each test below drives real keys into a real App with real plugin files on
 * disk, and checks the three things a user would:
 *
 *   · the plugin's UI is gone (and its code is not running);
 *   · the choice is in config.json, so the next boot honours it;
 *   · the row it left behind is how it is switched back on.
 *
 * `TUI_CONFIG_DIR` is re-pointed at a tilde-free directory for the reason
 * `plugin-install.test.tsx` explains: a plugin directory is a real filesystem
 * path, and the global isolation's `os.tmpdir()` contains an 8.3 tilde that the
 * bundler's dynamic-import handler cannot decode.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { App } from '../src/app.js'
import { mountInWindow } from './render-real.js'

/** A config dir with `files` installed as plugins, plus an optional config.json. */
function configWith(files: Record<string, string>, config?: Record<string, unknown>): string {
  const root = join(process.cwd(), 'node_modules', '.waw-plugin-toggle')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'cfg-'))
  mkdirSync(join(dir, 'plugins'), { recursive: true })
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, 'plugins', name), body)
  if (config) writeFileSync(join(dir, 'config.json'), JSON.stringify(config, null, 2))
  return dir
}

/** Poll the rendered frame until `needle` appears, or give up loudly. */
async function waitFrame(rows: () => string[], needle: string, ms = 3000): Promise<string> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const frame = rows().join('\n')
    if (frame.includes(needle)) return frame
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`never painted: ${needle}\n---\n${rows().join('\n')}`)
}

/** Poll until the frame NO LONGER shows `needle` — for things that must go. */
async function waitGone(rows: () => string[], needle: string, ms = 3000): Promise<string> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const frame = rows().join('\n')
    if (!frame.includes(needle)) return frame
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`never went away: ${needle}\n---\n${rows().join('\n')}`)
}

/** A plugin that mounts a panel and records that its top level ran. */
const panelPlugin = (name: string) => `export default (api) => {
  api.mount({ uiId: '${name}.panel', plugin: '${name}', title: '${name} panel', slot: 'panel', lifecycle: 'active', pids: [], render: () => null })
}`

function disabledList(dir: string): unknown {
  const text = readFileSync(join(dir, 'config.json'), 'utf8')
  return (JSON.parse(text) as { plugins?: { disabledPlugins?: unknown } }).plugins?.disabledPlugins
}

/** Open /plugins and wait for the registry to paint; returns that frame. */
async function openRegistry(
  send: (s: string) => Promise<void>,
  rows: () => string[],
): Promise<string> {
  await send('/plugins')
  await send('\r')
  return waitFrame(rows, 'plugins —')
}

describe('a UI plugin can be switched off and back on', () => {
  it('unloads on d, and writes the choice where the next boot will find it', async () => {
    const dir = configWith({ 'sidebar.plugin.mjs': panelPlugin('sidebar') })
    process.env.TUI_CONFIG_DIR = dir

    const t = await mountInWindow(120, 34, createElement(App))
    await waitFrame(t.rows, 'sidebar panel')
    await openRegistry(t.send, t.rows)
    await waitFrame(t.rows, 'sidebar')

    await t.send('d')
    // The plugin's own pane is gone — not merely hidden: the loader unmounted it.
    await waitGone(t.rows, 'sidebar panel')
    // And its row is still there, now reporting that it is off. This is the
    // assertion the whole file-list design exists for: without it, `d` would
    // hide the only thing it could be pressed on again.
    const frame = await waitFrame(t.rows, 'off')
    t.unmount()

    expect(frame).toContain('sidebar')
    expect(disabledList(dir)).toEqual(['sidebar'])
  })

  it('honours the choice on the next boot, without importing the file', async () => {
    // The assertion that makes the switch real rather than cosmetic: "off" has to
    // mean the plugin's CODE does not run. A plugin is third-party code, so
    // importing it and then declining to draw would execute a file the user
    // turned off.
    const dir = configWith(
      {
        'sidebar.plugin.mjs': `globalThis.__sidebarRan = true
${panelPlugin('sidebar')}`,
      },
      { plugins: { disabledPlugins: ['sidebar'] } },
    )
    process.env.TUI_CONFIG_DIR = dir

    const t = await mountInWindow(120, 34, createElement(App))
    const frame = await openRegistry(t.send, t.rows)
    // No pane, no import.
    expect(frame).not.toContain('sidebar panel')
    expect((globalThis as Record<string, unknown>).__sidebarRan).toBeUndefined()
    // But it is listed and named as off, so it can be brought back.
    expect(frame).toContain('sidebar')
    expect(frame).toContain('off')
    t.unmount()
  })

  it('loads it back on d, and takes it out of the config', async () => {
    // The other direction. A switch that only turns things off is a one-way door,
    // and the file row is the handle on the other side.
    const dir = configWith(
      { 'sidebar.plugin.mjs': panelPlugin('sidebar') },
      { plugins: { disabledPlugins: ['sidebar'] } },
    )
    process.env.TUI_CONFIG_DIR = dir

    const t = await mountInWindow(120, 34, createElement(App))
    await openRegistry(t.send, t.rows)
    await waitFrame(t.rows, 'off')

    await t.send('d')
    // The panel it mounts is now on screen…
    await waitFrame(t.rows, 'sidebar panel')
    t.unmount()

    // …and the file it came from is no longer recorded as off.
    expect(disabledList(dir)).toEqual([])
  })

  it('keeps the rest of the user’s plugin config through the write', async () => {
    // The write merges into the `plugins` block. A switch that quietly dropped
    // the user's autoLoad list would be a worse bug than the one it fixes.
    const dir = configWith(
      { 'sidebar.plugin.mjs': panelPlugin('sidebar') },
      { plugins: { autoLoad: ['something-else'], storePath: '/tmp/keep-me.json' } },
    )
    process.env.TUI_CONFIG_DIR = dir

    const t = await mountInWindow(120, 34, createElement(App))
    await waitFrame(t.rows, 'sidebar panel')
    await openRegistry(t.send, t.rows)
    await t.send('d')
    await waitGone(t.rows, 'sidebar panel')
    t.unmount()

    const written = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      plugins: Record<string, unknown>
    }
    expect(written.plugins.disabledPlugins).toEqual(['sidebar'])
    expect(written.plugins.autoLoad).toEqual(['something-else'])
    expect(written.plugins.storePath).toBe('/tmp/keep-me.json')
  })
})
