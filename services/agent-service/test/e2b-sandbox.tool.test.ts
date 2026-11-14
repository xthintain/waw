// e2b_sandbox 工具 + 自托管连接器单测：mock SandboxFactory（fake），覆盖建沙箱/复用/resume/各子操作/黑名单 HITL。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createE2bSandboxHandler,
  registerE2bSandboxTool,
  E2bSandboxConnector,
} from '../src/business/tools/host/e2b-sandbox.tool'
import type { SandboxFactory } from '../src/business/tools/host/e2b-sandbox.connector'
import type { SandboxLike } from '../src/business/tools/host/e2b-sandbox.tool'
import type { ToolContext } from '../src/business/tools/surface/tool-registry'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerBuiltinTools } from '../src/business/tools'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import { SHELL_APPROVAL_REQUIRED } from '../src/business/settings/shell-policy'

function makeSettings(dir: string): WorkspaceSettingsService {
  const settingsPath = join(dir, 'workspace-settings.json')
  process.env.WORKSPACE_SETTINGS_PATH = settingsPath
  writeFileSync(settingsPath, JSON.stringify({ workspaceRoot: dir }))
  return new WorkspaceSettingsService()
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    requestId: 'req1',
    signal: new AbortController().signal,
    ...overrides,
  }
}

/** fake sandbox，记录调用。 */
function makeFakeSandbox(): {
  sandbox: SandboxLike
  calls: { commands: string[]; writes: string[]; reads: string[]; killed: boolean }
} {
  const calls = {
    commands: [] as string[],
    writes: [] as string[],
    reads: [] as string[],
    killed: false,
  }
  const sandbox: SandboxLike = {
    sandboxId: 'sandbox_test_1',
    commands: {
      run: async (cmd) => {
        calls.commands.push(cmd)
        return { stdout: `out:${cmd}`, stderr: '', exitCode: 0 }
      },
    },
    files: {
      write: async (path) => {
        calls.writes.push(path)
      },
      read: async (path) => {
        calls.reads.push(path)
        return `data:${path}`
      },
    },
    kill: async () => {
      calls.killed = true
    },
  }
  return { sandbox, calls }
}

/** fake SandboxFactory：create 每次建新 sandbox，connect 记录（模拟 resume）。 */
function makeFakeFactory(sandbox: SandboxLike): {
  factory: SandboxFactory
  created: number
  connected: string[]
} {
  const created = { n: 0 }
  const connected: string[] = []
  return {
    factory: {
      create: async () => {
        created.n++
        return sandbox
      },
      connect: async (sandboxId) => {
        connected.push(sandboxId)
        return sandbox
      },
    },
    created,
    connected,
  }
}

describe('e2b_sandbox run_command（自托管连接器）', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    delete process.env.WORKSPACE_SETTINGS_PATH
  })

  it('成功执行命令并返回 stdout', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox, calls } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)

    const res = await handler({ action: 'run_command', command: 'ls -la' }, makeCtx())
    expect(res.isError).toBeFalsy()
    const text = JSON.parse(String(res.content[0]?.text ?? '{}'))
    expect(text.stdout).toBe('out:ls -la')
    expect(calls.commands).toEqual(['ls -la'])
  })

  it('命令 exitCode 非 0 时标记 isError', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const sandbox: SandboxLike = {
      sandboxId: 's',
      commands: { run: async () => ({ stdout: '', stderr: 'boom', exitCode: 1 }) },
      files: { write: async () => {}, read: async () => '' },
      kill: async () => {},
    }
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)
    const res = await handler({ action: 'run_command', command: 'false' }, makeCtx())
    expect(res.isError).toBe(true)
  })

  it('缺 command 报错', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)
    const res = await handler({ action: 'run_command' }, makeCtx())
    expect(res.isError).toBe(true)
  })
})

describe('e2b_sandbox 黑名单 HITL', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    delete process.env.WORKSPACE_SETTINGS_PATH
  })

  it('run_command 命中黑名单返回 approval-required payload', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settingsPath = join(dir, 'workspace-settings.json')
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    writeFileSync(
      settingsPath,
      JSON.stringify({
        workspaceRoot: dir,
        shell: { whitelist: [], blacklist: ['rm -rf *'], allowCustomCwd: false },
      }),
    )
    const settings = new WorkspaceSettingsService()
    const { sandbox, calls } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)

    const res = await handler({ action: 'run_command', command: 'rm -rf /tmp/x' }, makeCtx())
    expect(res.isError).toBeFalsy()
    const text = JSON.parse(String(res.content[0]?.text ?? '{}'))
    expect(text[SHELL_APPROVAL_REQUIRED]).toBe(true)
    expect(calls.commands).toHaveLength(0)
  })

  it('bypassShellBlacklist 时跳过黑名单并执行', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settingsPath = join(dir, 'workspace-settings.json')
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    writeFileSync(
      settingsPath,
      JSON.stringify({
        workspaceRoot: dir,
        shell: { whitelist: [], blacklist: ['rm -rf *'], allowCustomCwd: false },
      }),
    )
    const settings = new WorkspaceSettingsService()
    const { sandbox, calls } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)

    const res = await handler(
      { action: 'run_command', command: 'rm -rf /tmp/x' },
      makeCtx({ bypassShellBlacklist: true }),
    )
    expect(res.isError).toBeFalsy()
    const text = JSON.parse(String(res.content[0]?.text ?? '{}'))
    expect(text.shellApproved).toBe(true)
    expect(calls.commands).toEqual(['rm -rf /tmp/x'])
  })
})

describe('e2b_sandbox 连接器：按需创建 / 复用 / 休眠 resume', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    delete process.env.WORKSPACE_SETTINGS_PATH
  })

  it('首次执行 create 沙箱，后续复用不重建', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const { factory, created, connected } = makeFakeFactory(sandbox)
    const connector = new E2bSandboxConnector(factory)
    const handler = createE2bSandboxHandler(settings, connector)

    await handler({ action: 'list' }, makeCtx())
    await handler({ action: 'list' }, makeCtx())
    expect(created.n).toBe(1)
    expect(connected).toHaveLength(0)
  })

  it('kill 后重新创建', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const { factory, created } = makeFakeFactory(sandbox)
    const connector = new E2bSandboxConnector(factory)
    const handler = createE2bSandboxHandler(settings, connector)

    await handler({ action: 'list' }, makeCtx())
    await handler({ action: 'kill' }, makeCtx())
    await handler({ action: 'list' }, makeCtx())
    expect(created.n).toBe(2)
  })

  it('连接失败返回错误', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const factory: SandboxFactory = {
      create: async () => {
        throw new Error('cannot connect self-hosted e2b')
      },
      connect: async () => {
        throw new Error('cannot connect self-hosted e2b')
      },
    }
    const connector = new E2bSandboxConnector(factory)
    const handler = createE2bSandboxHandler(settings, connector)
    const res = await handler({ action: 'list' }, makeCtx())
    expect(res.isError).toBe(true)
    expect(String(res.content[0]?.text)).toContain('失败')
  })
})

describe('e2b_sandbox 文件操作与生命周期', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    delete process.env.WORKSPACE_SETTINGS_PATH
  })

  it('write_file / read_file 走沙箱 files', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox, calls } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)

    const w = await handler(
      { action: 'write_file', path: '/home/user/a.txt', data: 'hi' },
      makeCtx(),
    )
    expect(w.isError).toBeFalsy()
    expect(calls.writes).toEqual(['/home/user/a.txt'])

    const r = await handler({ action: 'read_file', path: '/home/user/a.txt' }, makeCtx())
    expect(r.isError).toBeFalsy()
    const rt = JSON.parse(String(r.content[0]?.text ?? '{}'))
    expect(rt.data).toBe('data:/home/user/a.txt')
    expect(calls.reads).toEqual(['/home/user/a.txt'])
  })

  it('kill 销毁沙箱', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox, calls } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)

    const res = await handler({ action: 'kill' }, makeCtx())
    expect(res.isError).toBeFalsy()
    expect(calls.killed).toBe(true)
  })

  it('非法 action 报错', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)
    const res = await handler({ action: 'nope' }, makeCtx())
    expect(res.isError).toBe(true)
  })
})

describe('e2b_sandbox 注册进 ToolRegistry', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    delete process.env.WORKSPACE_SETTINGS_PATH
    delete process.env.WORKSPACE_ROOT
  })

  it('registerBuiltinTools(settings) 后注册 e2b_sandbox 且挂在内置插件', () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settingsPath = join(dir, 'workspace-settings.json')
    process.env.WORKSPACE_SETTINGS_PATH = settingsPath
    process.env.WORKSPACE_ROOT = dir
    writeFileSync(settingsPath, JSON.stringify({ workspaceRoot: dir }))
    const settings = new WorkspaceSettingsService()
    const registry = new ToolRegistry()
    registerBuiltinTools(registry, settings)
    const def = registry.get('sandbox::e2b')?.definition
    expect(def?.pluginId).toBe('hub:builtin')
    expect(def?.source).toBe('builtin')
    expect(registry.list().map((t) => t.name)).toContain('sandbox::e2b')
  })

  it('registerE2bSandboxTool 可注入 fake connector 并执行', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const registry = new ToolRegistry()
    registerE2bSandboxTool(registry, settings, connector)
    const handler = registry.get('sandbox::e2b')?.handler
    expect(handler).toBeTruthy()
    const res = await handler!({ action: 'run_command', command: 'echo hi' }, makeCtx())
    expect(res.isError).toBeFalsy()
    const text = JSON.parse(String(res.content[0]?.text ?? '{}'))
    expect(text.stdout).toBe('out:echo hi')
  })
})

describe('e2b_sandbox 动态连接地址', () => {
  let dir: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    delete process.env.WORKSPACE_SETTINGS_PATH
  })

  it('connect 更新配置并重置连接', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)

    // 先建立一次连接
    await handler({ action: 'list' }, makeCtx())

    // connect 到局域网地址
    const res = await handler(
      {
        action: 'connect',
        apiUrl: 'http://192.168.1.10:3000',
        sandboxUrl: 'http://192.168.1.10:49983',
      },
      makeCtx(),
    )
    expect(res.isError).toBeFalsy()
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.connected).toBe(true)
    expect(t.config.apiUrl).toBe('http://192.168.1.10:3000')
    expect(t.config.sandboxUrl).toBe('http://192.168.1.10:49983')
    // 连接已重置：sandboxId 清空，next ensure 重建
    expect(connector.currentSandboxId).toBeUndefined()
    await handler({ action: 'list' }, makeCtx())
    expect(connector.currentSandboxId).toBeTruthy()
  })

  it('get_config 脱敏 apiKey', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory, {
      apiKey: 'e2b_secret_key_1234',
    })
    const handler = createE2bSandboxHandler(settings, connector)

    const res = await handler({ action: 'get_config' }, makeCtx())
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.config.apiKey).toContain('****')
    expect(t.config.apiKey).not.toContain('secret')
  })

  it('connect 无地址时保留原配置', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory, {
      apiUrl: 'http://a:3000',
    })
    const handler = createE2bSandboxHandler(settings, connector)

    const res = await handler({ action: 'connect', template: 'py' }, makeCtx())
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.config.apiUrl).toBe('http://a:3000')
    expect(t.config.template).toBe('py')
  })

  it('非法 action 报错', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)
    const res = await handler({ action: 'nope' }, makeCtx())
    expect(res.isError).toBe(true)
  })
})

describe('e2b_sandbox 历史记忆与复用', () => {
  let dir: string
  let histPath: string
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    delete process.env.WORKSPACE_SETTINGS_PATH
    delete process.env.E2B_HISTORY_PATH
  })

  it('connect 自动写入历史，list_history 可查', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    histPath = join(dir, 'history.json')
    process.env.E2B_HISTORY_PATH = histPath
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)

    await handler(
      {
        action: 'connect',
        apiUrl: 'http://192.168.1.50:3000',
        sandboxUrl: 'http://192.168.1.50:49983',
      },
      makeCtx(),
    )
    const res = await handler({ action: 'list_history' }, makeCtx())
    expect(res.isError).toBeFalsy()
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.count).toBe(1)
    expect(t.items[0].apiUrl).toBe('http://192.168.1.50:3000')
  })

  it('connect_from_history 用历史配置连回', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    histPath = join(dir, 'history.json')
    process.env.E2B_HISTORY_PATH = histPath
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)

    await handler(
      { action: 'connect', apiUrl: 'http://10.0.0.9:3000', sandboxUrl: 'http://10.0.0.9:49983' },
      makeCtx(),
    )
    const hist = await handler({ action: 'list_history' }, makeCtx())
    const id = JSON.parse(String(hist.content[0]?.text)).items[0].id

    // 模拟换到别的连接，再复用历史
    await handler({ action: 'connect', apiUrl: 'http://other:3000' }, makeCtx())
    const res = await handler({ action: 'connect_from_history', id }, makeCtx())
    expect(res.isError).toBeFalsy()
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.connected).toBe(true)
    expect(t.config.apiUrl).toBe('http://10.0.0.9:3000')
    expect(t.config.sandboxUrl).toBe('http://10.0.0.9:49983')
  })

  it('connect_from_history 记录不存在时报错', async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2b-test-'))
    histPath = join(dir, 'history.json')
    process.env.E2B_HISTORY_PATH = histPath
    const settings = makeSettings(dir)
    const { sandbox } = makeFakeSandbox()
    const connector = new E2bSandboxConnector(makeFakeFactory(sandbox).factory)
    const handler = createE2bSandboxHandler(settings, connector)
    const res = await handler({ action: 'connect_from_history', id: 'nope' }, makeCtx())
    expect(res.isError).toBe(true)
  })
})
