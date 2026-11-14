import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import { registerSetShellProxyTool } from '../src/business/tools/host/shell-proxy.tool'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { buildProxyEnv } from '../src/business/tools/host/run-command-in-context'
import { createShellExecHandler } from '../src/business/tools/host/shell-exec.tool'
import * as runShellMod from '../src/shared/run-shell'

const ctx = { requestId: 'req-proxy', signal: new AbortController().signal }

describe('buildProxyEnv', () => {
  it('无代理设置时返回空 env', () => {
    expect(buildProxyEnv(undefined)).toEqual({})
    expect(buildProxyEnv({})).toEqual({})
    expect(buildProxyEnv({ url: '  ' })).toEqual({})
  })

  it('设置 url 后注入全部代理变量', () => {
    const env = buildProxyEnv({ url: 'http://127.0.0.1:7890' })
    expect(env.HTTP_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.http_proxy).toBe('http://127.0.0.1:7890')
    expect(env.ALL_PROXY).toBe('http://127.0.0.1:7890')
    // 默认 NO_PROXY 兜底
    expect(env.NO_PROXY).toContain('localhost')
  })

  it('支持自定义 noProxy', () => {
    const env = buildProxyEnv({ url: 'socks5://127.0.0.1:1080', noProxy: 'internal.corp' })
    expect(env.HTTPS_PROXY).toBe('socks5://127.0.0.1:1080')
    expect(env.NO_PROXY).toBe('internal.corp')
  })
})

describe('shell::set_proxy', () => {
  let dir: string
  let settingsPath: string
  let prevPath: string | undefined
  let prevRoot: string | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-proxy-'))
    settingsPath = join(dir, 'workspace-settings.json')
    prevPath = process.env.WORKSPACE_SETTINGS_PATH
    prevRoot = process.env.WORKSPACE_ROOT
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    process.env.WORKSPACE_ROOT = dir
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (prevPath === undefined) delete process.env.WORKSPACE_SETTINGS_PATH
    else process.env.WORKSPACE_SETTINGS_PATH = prevPath
    if (prevRoot === undefined) delete process.env.WORKSPACE_ROOT
    else process.env.WORKSPACE_ROOT = prevRoot
    rmSync(dir, { recursive: true, force: true })
  })

  it('设置代理后 get 返回 url，shell::exec 注入代理 env', async () => {
    const settings = new WorkspaceSettingsService()
    const registry = new ToolRegistry()
    registerSetShellProxyTool(registry, settings)

    const setHandler = registry.get('shell::set_proxy')!.handler
    const setRes = await setHandler({ url: 'http://127.0.0.1:7890' }, ctx)
    expect(setRes.isError).toBeFalsy()

    const cur = await settings.get()
    expect(cur.shellProxy?.url).toBe('http://127.0.0.1:7890')

    // shell::exec 会把代理 env 传给 runShell
    const spy = vi.spyOn(runShellMod, 'runShell').mockResolvedValue({
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      timedOut: false,
      truncated: false,
    })
    const execHandler = createShellExecHandler(settings)
    const r = await execHandler(
      { command: 'curl -I http://example.com' },
      { ...ctx, shellProxy: cur.shellProxy },
    )
    expect(spy).toHaveBeenCalledTimes(1)
    const runShellArgs = spy.mock.calls[0][0]
    expect(runShellArgs.env?.HTTP_PROXY).toBe('http://127.0.0.1:7890')
    expect(runShellArgs.env?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    expect(r.isError).toBeFalsy()
  })

  it('传空 url 清除代理', async () => {
    const settings = new WorkspaceSettingsService()
    const registry = new ToolRegistry()
    registerSetShellProxyTool(registry, settings)
    const setHandler = registry.get('shell::set_proxy')!.handler

    await setHandler({ url: 'http://127.0.0.1:7890' }, ctx)
    expect((await settings.get()).shellProxy?.url).toBe('http://127.0.0.1:7890')

    const clear = await setHandler({ url: '' }, ctx)
    expect(clear.isError).toBeFalsy()
    expect((await settings.get()).shellProxy?.url).toBeFalsy()
  })
})
