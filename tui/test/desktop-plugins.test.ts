/**
 * Where the installed app finds the desktop plugins and the Go binaries.
 *
 * The bundle at `~/.local/share/waw/host` has no repository above it, so a
 * checkout-relative path silently pointed at `~/.local/share/waw/desktop/...`
 * and every remote feature failed with "remote-bridge missing". These tests pin
 * the order: explicit override → checkout (fresh sources in `pnpm dev`) →
 * installed extras (`scripts/install-extras.mjs`).
 */
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveBdyBinary } from '../src/host/bdy/bdy-core.js'
import { resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import {
  desktopPluginDirs,
  desktopPluginFile,
  desktopPluginsDir,
  existingDesktopPluginDirs,
  wawExtrasDir,
} from '../src/host/desktop-plugins.js'

const CHECKOUT = resolve('/data/waw/host/dist/host', '../../../desktop/agent-desktop/src/plugins')
// `resolve`, not `join`: the source resolves XDG_DATA_HOME against the drive on
// Windows, so a bare `join('/data', …)` would never match.
const EXTRAS = resolve('/data/waw/extras', 'plugins')

const noExists = () => false

function options(extra: Record<string, unknown> = {}) {
  return {
    here: '/data/waw/host/dist/host',
    env: { XDG_DATA_HOME: '/data' } as NodeJS.ProcessEnv,
    home: '/home/user',
    exists: noExists,
    ...extra,
  }
}

describe('desktop plugin directories', () => {
  it('looks at the checkout before the installed extras copy', () => {
    expect(desktopPluginDirs(options())).toEqual([CHECKOUT, EXTRAS])
  })

  it('lets WAW_DESKTOP_PLUGINS_DIR win', () => {
    const env = { XDG_DATA_HOME: '/data', WAW_DESKTOP_PLUGINS_DIR: '/opt/plugins' }
    expect(desktopPluginDirs(options({ env }))[0]).toBe(resolve('/opt/plugins'))
  })

  it('honours WAW_EXTRAS_DIR and XDG_DATA_HOME', () => {
    expect(wawExtrasDir(options())).toBe(resolve('/data/waw/extras'))
    expect(wawExtrasDir(options({ env: { WAW_EXTRAS_DIR: '/srv/waw-extras' } }))).toBe(
      resolve('/srv/waw-extras'),
    )
    expect(wawExtrasDir(options({ env: {}, home: '/home/user' }))).toBe(
      join('/home/user', '.local', 'share', 'waw', 'extras'),
    )
  })

  it('finds the installed extras when the checkout is gone', () => {
    const exists = (path: string) => path === EXTRAS || path === join(EXTRAS, 'remote-bridge.mjs')
    const opts = options({ exists })
    expect(existingDesktopPluginDirs(opts)).toEqual([EXTRAS])
    expect(desktopPluginsDir(opts)).toBe(EXTRAS)
    expect(desktopPluginFile('remote-bridge.mjs', opts)).toBe(join(EXTRAS, 'remote-bridge.mjs'))
  })

  it('prefers the checkout when both exist', () => {
    const exists = (path: string) => path === CHECKOUT || path === EXTRAS
    expect(desktopPluginsDir(options({ exists }))).toBe(CHECKOUT)
  })

  it('reports null when neither install has plugins', () => {
    expect(desktopPluginsDir(options())).toBeNull()
    expect(desktopPluginFile('remote-bridge.mjs', options())).toBeNull()
  })
})

describe('resolveBdyBinary', () => {
  const previousExtras = process.env.WAW_EXTRAS_DIR
  const previousResources = process.env.WAW_RESOURCES_DIR

  afterEach(() => {
    if (previousExtras === undefined) delete process.env.WAW_EXTRAS_DIR
    else process.env.WAW_EXTRAS_DIR = previousExtras
    if (previousResources === undefined) delete process.env.WAW_RESOURCES_DIR
    else process.env.WAW_RESOURCES_DIR = previousResources
  })

  it('falls back to the installed extras bin when there is no checkout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-extras-bdy-'))
    const extras = join(dir, 'extras')
    const cwd = join(dir, 'host')
    await mkdir(join(extras, 'bin'), { recursive: true })
    await mkdir(cwd, { recursive: true })
    const name = process.platform === 'win32' ? 'bdy-core.exe' : 'bdy-core'
    await writeFile(join(extras, 'bin', name), '')
    delete process.env.WAW_RESOURCES_DIR
    process.env.WAW_EXTRAS_DIR = extras

    expect(resolveBdyBinary(cwd)).toBe(join(extras, 'bin', name))
  })

  it('prefers the bundled resource bin before extras', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-resources-bdy-'))
    const resources = join(dir, 'resources')
    const cwd = join(resources, 'host')
    const extras = join(dir, 'extras')
    const name = process.platform === 'win32' ? 'bdy-core.exe' : 'bdy-core'
    await mkdir(join(resources, 'bin'), { recursive: true })
    await mkdir(join(extras, 'bin'), { recursive: true })
    await mkdir(cwd, { recursive: true })
    await writeFile(join(resources, 'bin', name), '')
    await writeFile(join(extras, 'bin', name), '')
    process.env.WAW_RESOURCES_DIR = resources
    process.env.WAW_EXTRAS_DIR = extras

    expect(resolveBdyBinary(cwd)).toBe(join(resources, 'bin', name))
  })

  it('finds the bundled sidecar relative to <resources>/host cwd', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-bundled-bdy-'))
    const resources = join(dir, 'resources')
    const cwd = join(resources, 'host')
    const name = process.platform === 'win32' ? 'bdy-core.exe' : 'bdy-core'
    await mkdir(join(resources, 'bin'), { recursive: true })
    await mkdir(cwd, { recursive: true })
    await writeFile(join(resources, 'bin', name), '')
    delete process.env.WAW_RESOURCES_DIR
    process.env.WAW_EXTRAS_DIR = join(dir, 'missing-extras')

    expect(resolveBdyBinary(cwd)).toBe(join(resources, 'bin', name))
  })
})

describe('resolveWawToolsBinary', () => {
  const previousExtras = process.env.WAW_EXTRAS_DIR
  const previousResources = process.env.WAW_RESOURCES_DIR
  const previousTools = process.env.WAW_TOOLS_BIN

  afterEach(() => {
    if (previousExtras === undefined) delete process.env.WAW_EXTRAS_DIR
    else process.env.WAW_EXTRAS_DIR = previousExtras
    if (previousResources === undefined) delete process.env.WAW_RESOURCES_DIR
    else process.env.WAW_RESOURCES_DIR = previousResources
    if (previousTools === undefined) delete process.env.WAW_TOOLS_BIN
    else process.env.WAW_TOOLS_BIN = previousTools
  })

  it('prefers WAW_RESOURCES_DIR/bin before extras', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-resources-tools-'))
    const resources = join(dir, 'resources')
    const cwd = join(dir, 'host')
    const extras = join(dir, 'extras')
    const name = process.platform === 'win32' ? 'waw-tools.exe' : 'waw-tools'
    await mkdir(join(resources, 'bin'), { recursive: true })
    await mkdir(join(extras, 'bin'), { recursive: true })
    await mkdir(cwd, { recursive: true })
    await writeFile(join(resources, 'bin', name), '')
    await writeFile(join(extras, 'bin', name), '')
    delete process.env.WAW_TOOLS_BIN
    process.env.WAW_RESOURCES_DIR = resources
    process.env.WAW_EXTRAS_DIR = extras

    expect(resolveWawToolsBinary(cwd)).toBe(join(resources, 'bin', name))
  })

  it('finds the bundled sidecar relative to <resources>/host cwd', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-bundled-tools-'))
    const resources = join(dir, 'resources')
    const cwd = join(resources, 'host')
    const name = process.platform === 'win32' ? 'waw-tools.exe' : 'waw-tools'
    await mkdir(join(resources, 'bin'), { recursive: true })
    await mkdir(cwd, { recursive: true })
    await writeFile(join(resources, 'bin', name), '')
    delete process.env.WAW_TOOLS_BIN
    delete process.env.WAW_RESOURCES_DIR
    process.env.WAW_EXTRAS_DIR = join(dir, 'missing-extras')

    expect(resolveWawToolsBinary(cwd)).toBe(join(resources, 'bin', name))
  })
})
