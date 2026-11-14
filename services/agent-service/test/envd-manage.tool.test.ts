// envd_manage 工具单测：注入 mock dockerode（EnvdDockerLike），覆盖各 action 与注册。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createEnvdManageHandler,
  ENVD_ACTIONS,
  ENVD_CONTAINER,
  registerEnvdManageTool,
  type EnvdDockerLike,
} from '../src/business/tools/host/envd-manage.tool'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerBuiltinTools } from '../src/business/tools'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'

const ctx = { requestId: 'req', signal: new AbortController().signal }

/** 造一个 fake dockerode。state 可调（容器是否存在 / 是否运行）。 */
function makeDocker(
  initial: { exists: boolean; running: boolean } = { exists: true, running: true },
) {
  const calls: string[] = []
  let exists = initial.exists
  let running = initial.running
  const docker: EnvdDockerLike = {
    listContainers: async () => {
      calls.push('listContainers')
      if (!exists) return []
      return [
        {
          Id: 'abc123',
          Names: [`/${ENVD_CONTAINER}`],
          State: running ? 'running' : 'exited',
          Status: running ? 'Up 5 min' : 'Exited (0)',
          Image: 'envd-debug',
        },
      ]
    },
    createContainer: async (opts) => {
      calls.push('createContainer:' + opts.Image)
      exists = true
      return {
        id: 'newid',
        start: async () => {
          calls.push('start:new')
          running = true
        },
      }
    },
    getContainer: (id) => ({
      start: async () => {
        calls.push('start:' + id)
        running = true
      },
      stop: async () => {
        calls.push('stop:' + id)
        running = false
      },
      restart: async () => {
        calls.push('restart:' + id)
        running = true
      },
      inspect: async () => ({ State: { Running: running } }),
      logs: async () => {
        calls.push('logs:' + id)
        return Buffer.from('line1\nline2\n')
      },
    }),
  }
  return { docker, calls }
}

describe('envd_manage 各 action（mock dockerode）', () => {
  it('status 返回容器状态', async () => {
    const { docker } = makeDocker()
    const handler = createEnvdManageHandler({ docker })
    const res = await handler({ action: 'status' }, ctx)
    expect(res.isError).toBeFalsy()
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.running).toBe(true)
    expect(t.id).toBe('abc123')
    expect(t.image).toBe('envd-debug')
  })

  it('status 容器不存在时返回 running:false', async () => {
    const { docker } = makeDocker({ exists: false })
    const handler = createEnvdManageHandler({ docker })
    const res = await handler({ action: 'status' }, ctx)
    expect(JSON.parse(String(res.content[0]?.text)).exists).toBe(false)
  })

  it('start 已存在容器时 start 而非 create', async () => {
    const { docker, calls } = makeDocker({ exists: true, running: false })
    const handler = createEnvdManageHandler({ docker })
    const res = await handler({ action: 'start' }, ctx)
    expect(res.isError).toBeFalsy()
    expect(calls.some((c) => c.startsWith('start:'))).toBe(true)
    expect(calls.some((c) => c.startsWith('createContainer'))).toBe(false)
  })

  it('start 容器不存在时 create + start', async () => {
    const { docker, calls } = makeDocker({ exists: false })
    const handler = createEnvdManageHandler({ docker })
    const res = await handler({ action: 'start' }, ctx)
    expect(res.isError).toBeFalsy()
    expect(calls.some((c) => c.startsWith('createContainer:envd-debug'))).toBe(true)
    expect(calls.some((c) => c === 'start:new')).toBe(true)
  })

  it('stop / restart 调用对应方法', async () => {
    const { docker, calls } = makeDocker()
    const handler = createEnvdManageHandler({ docker })
    await handler({ action: 'stop' }, ctx)
    expect(calls.some((c) => c.startsWith('stop:'))).toBe(true)
    await handler({ action: 'restart' }, ctx)
    expect(calls.some((c) => c.startsWith('restart:'))).toBe(true)
  })

  it('logs 返回容器日志文本', async () => {
    const { docker, calls } = makeDocker()
    const handler = createEnvdManageHandler({ docker })
    const res = await handler({ action: 'logs', tail: 10 }, ctx)
    expect(res.isError).toBeFalsy()
    expect(calls.some((c) => c.startsWith('logs:'))).toBe(true)
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.logs).toContain('line1')
  })

  it('非法 action 报错', async () => {
    const { docker } = makeDocker()
    const handler = createEnvdManageHandler({ docker })
    const res = await handler({ action: 'nope' }, ctx)
    expect(res.isError).toBe(true)
  })

  it('docker 抛错返回错误', async () => {
    const docker = {
      listContainers: async () => {
        throw new Error('socket denied')
      },
    } as unknown as EnvdDockerLike
    const handler = createEnvdManageHandler({ docker })
    const res = await handler({ action: 'status' }, ctx)
    expect(res.isError).toBe(true)
    expect(String(res.content[0]?.text)).toContain('socket denied')
  })
})

describe('envd_manage 工具定义与注册', () => {
  it('action 枚举齐全', () => {
    expect(ENVD_ACTIONS).toEqual(['status', 'start', 'stop', 'restart', 'logs'])
  })

  it('registerEnvdManageTool 注册后 handler 可执行', async () => {
    const { docker } = makeDocker()
    const registry = new ToolRegistry()
    registerEnvdManageTool(registry, { docker })
    const handler = registry.get('sandbox::envd')?.handler
    expect(handler).toBeTruthy()
    const res = await handler!({ action: 'status' }, ctx)
    expect(res.isError).toBeFalsy()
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
    expect(registry.get('sandbox::envd')?.definition.source).toBe('builtin')
  })
})
