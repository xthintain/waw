// plugin-local-install 单测（mock runShell）。
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/shared/run-shell', () => ({
  shellQuote: (v: string) => `'${v.replace(/'/g, `'\\''`)}'`,
  runShell: vi.fn(),
}))

import { runShell } from '../src/shared/run-shell'
import {
  ensureLocalInstallConfig,
  installNpmPackage,
  isLocalPackagePresent,
  removeLocalInstall,
  resolveLocalLaunch,
} from '../src/business/plugin-hub/plugin-local-install'
import { LOCAL_INSTALL_PENDING_COMMAND } from '../src/business/plugin-hub/plugin-ref-resolver'

const mockedRunShell = vi.mocked(runShell)

describe('plugin-local-install', () => {
  let root: string
  const prevRoot = process.env.PLUGIN_INSTALL_ROOT

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'waw-plg-'))
    process.env.PLUGIN_INSTALL_ROOT = root
    mockedRunShell.mockReset()
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    if (prevRoot === undefined) delete process.env.PLUGIN_INSTALL_ROOT
    else process.env.PLUGIN_INSTALL_ROOT = prevRoot
  })

  it('installNpmPackage 调 npm --prefix 并解析 bin', async () => {
    mockedRunShell.mockImplementation(async (opts) => {
      expect(opts.command).toContain('install --prefix')
      expect(opts.command).toContain('demo-mcp@1.2.3')
      expect(opts.env?.PATH).toMatch(/:/)
      const entryId = 'e1'
      const pkgDir = join(root, entryId, 'node_modules', 'demo-mcp')
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(
        join(pkgDir, 'package.json'),
        JSON.stringify({ name: 'demo-mcp', version: '1.2.3', bin: { 'demo-mcp': 'cli.js' } }),
      )
      writeFileSync(join(pkgDir, 'cli.js'), '#!/usr/bin/env node\n')
      return { stdout: 'ok', stderr: '', exitCode: 0, timedOut: false, truncated: false }
    })

    const r = await installNpmPackage({
      entryId: 'e1',
      packageName: 'demo-mcp',
      version: '1.2.3',
    })
    expect(r.installPath).toBe(join(root, 'e1'))
    expect(r.resolvedVersion).toBe('1.2.3')
    expect(r.command).toBe(process.execPath)
    expect(r.args[0]).toContain('cli.js')
    expect(isLocalPackagePresent(r.installPath, 'demo-mcp')).toBe(true)
  })

  it('ensureLocalInstallConfig 缺失时重装', async () => {
    mockedRunShell.mockImplementation(async () => {
      const pkgDir = join(root, 'e2', 'node_modules', 'pkg')
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(
        join(pkgDir, 'package.json'),
        JSON.stringify({ name: 'pkg', version: '9.0.0', main: 'index.js' }),
      )
      writeFileSync(join(pkgDir, 'index.js'), '')
      return { stdout: '', stderr: '', exitCode: 0, timedOut: false, truncated: false }
    })

    const next = await ensureLocalInstallConfig('e2', {
      command: LOCAL_INSTALL_PENDING_COMMAND,
      installSource: 'npm',
      packageRef: 'pkg',
    })
    expect(next.installPath).toBe(join(root, 'e2'))
    expect(next.resolvedVersion).toBe('9.0.0')
    expect(next.command).toBe(process.execPath)
  })

  it('resolveLocalLaunch + removeLocalInstall', () => {
    const installPath = join(root, 'e3')
    const pkgDir = join(installPath, 'node_modules', 'x')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'x', version: '1.0.0', bin: 'run.js' }),
    )
    writeFileSync(join(pkgDir, 'run.js'), '')
    const launch = resolveLocalLaunch(installPath, 'x')
    expect(launch.resolvedVersion).toBe('1.0.0')
    removeLocalInstall(installPath)
    expect(isLocalPackagePresent(installPath, 'x')).toBe(false)
  })

  it('removeLocalInstall 跳过安装根之外的目录', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'waw-outside-'))
    writeFileSync(join(outside, 'keep.txt'), 'x')
    await removeLocalInstall(outside)
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true)
    rmSync(outside, { recursive: true, force: true })
  })
})
