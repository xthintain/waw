// envd_manage 工具单测：注入 exec mock，覆盖各 action 的命令拼装与结果处理。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createEnvdManageHandler,
  ENVD_ACTIONS,
  registerEnvdManageTool,
} from '../src/business/tools/envd-manage.tool'
import { ToolRegistry } from '../src/business/tools/tool-registry'
import { registerBuiltinTools } from '../src/business/tools'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'

const ctx = { requestId: 'req', signal: new AbortController().signal }

/** 记录被执行的命令，返回预设结果。 */
function makeExec() {
  const calls: string[] = []
  const exec = async (c: string) => {
    calls.push(c)
    return { stdout: `out:${c}`, stderr: '', exitCode: 0 }
  }
  return { calls, exec }
}

describe('envd_manage 命令拼装与执行', () => {
  it('status 拼装 docker ps', async () => {
    const { calls, exec } = makeExec()
    const handler = createEnvdManageHandler({ exec } as never)
    const res = await handler({ action: 'status' }, ctx)
    expect(res.isError).toBeFalsy()
    expect(calls[0]).toContain('docker ps -a --filter name=envd')
    expect(String(res.content[0]?.text)).toContain('out:')
  })

  it('start 先 start 再兜底 run 创建', async () => {
    const { calls, exec } = makeExec()
    const handler = createEnvdManageHandler({ exec } as never)
    await handler({ action: 'start' }, ctx)
    const cmd = calls[0]
    expect(cmd).toContain('docker start envd')
    expect(cmd).toContain(
      'docker run -d --name envd -p 49983:49983 -i envd-debug /usr/bin/envd -isnotfc -verbose',
    )
  })

  it('stop / restart 拼装对应 docker 命令', async () => {
    const { calls, exec } = makeExec()
    const handler = createEnvdManageHandler({ exec } as never)
    await handler({ action: 'stop' }, ctx)
    await handler({ action: 'restart' }, ctx)
    expect(calls[0]).toBe('docker stop envd')
    expect(calls[1]).toBe('docker restart envd')
  })

  it('logs 使用 tail 参数', async () => {
    const { calls, exec } = makeExec()
    const handler = createEnvdManageHandler({ exec } as never)
    await handler({ action: 'logs', tail: 10 }, ctx)
    expect(calls[0]).toContain('docker logs --tail 10 envd')
  })

  it('非法 action 报错', async () => {
    const { exec } = makeExec()
    const handler = createEnvdManageHandler({ exec } as never)
    const res = await handler({ action: 'nope' }, ctx)
    expect(res.isError).toBe(true)
  })

  it('exitCode 非 0 标记 isError', async () => {
    const exec = async () => ({ stdout: '', stderr: 'boom', exitCode: 1 })
    const handler = createEnvdManageHandler({ exec } as never)
    const res = await handler({ action: 'status' }, ctx)
    expect(res.isError).toBe(true)
  })

  it('exec 抛错返回错误', async () => {
    const exec = async () => {
      throw new Error('docker not available')
    }
    const handler = createEnvdManageHandler({ exec } as never)
    const res = await handler({ action: 'status' }, ctx)
    expect(res.isError).toBe(true)
    expect(String(res.content[0]?.text)).toContain('docker not available')
  })
})

describe('envd_manage 工具定义与注册', () => {
  it('action 枚举齐全', () => {
    expect(ENVD_ACTIONS).toEqual(['status', 'start', 'stop', 'restart', 'logs'])
  })

  it('registerEnvdManageTool 注册后 handler 可执行', async () => {
    const { calls, exec } = makeExec()
    const registry = new ToolRegistry()
    registerEnvdManageTool(registry, { exec } as never)
    const handler = registry.get('envd_manage')?.handler
    expect(handler).toBeTruthy()
    const res = await handler!({ action: 'status' }, ctx)
    expect(res.isError).toBeFalsy()
    expect(calls.length).toBeGreaterThan(0)
  })
})

describe('envd_manage 经 registerBuiltinTools 注册', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    delete process.env.WORKSPACE_SETTINGS_PATH
    delete process.env.WORKSPACE_ROOT
  })

  it('registerBuiltinTools(settings) 注册 envd_manage', () => {
    dir = mkdtempSync(join(tmpdir(), 'waw-envd-'))
    const settingsPath = join(dir, 'workspace-settings.json')
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    process.env.WORKSPACE_ROOT = dir
    writeFileSync(settingsPath, JSON.stringify({ workspaceRoot: dir }))
    const settings = new WorkspaceSettingsService()
    const registry = new ToolRegistry()
    registerBuiltinTools(registry, settings)
    expect(registry.get('envd_manage')?.definition.source).toBe('builtin')
  })
})
