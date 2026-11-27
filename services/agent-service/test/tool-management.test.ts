import { describe, expect, it, beforeEach, vi } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { RunToolSurface } from '../src/business/tools/surface/run-tool-surface'
import { registerToolManagementTools } from '../src/business/tools/surface/tool-management.tools'
import { SessionToolDisableStore } from '../src/business/tools/surface/session-tool-disables'
import type { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import type { SshRemoteService } from '../src/business/remote/ssh-remote.service'
import { RemoteAgentTokenService } from '../src/business/remote/remote-agent-token.service'
import { SHELL_APPROVAL_REQUIRED } from '../src/business/settings/shell-policy'

describe('tool management builtins', () => {
  let registry: ToolRegistry
  let surface: RunToolSurface

  beforeEach(() => {
    registry = new ToolRegistry()
    const settings = {
      evaluateShellCommand: async () => ({ ok: true as const, cwd: '/tmp' }),
    } as unknown as WorkspaceSettingsService
    registerToolManagementTools(registry, settings)
    surface = new RunToolSurface(registry)
  })

  it('register_tool 后可 advertise 并出现在 tools[]', async () => {
    const handler = registry.get('shell::register')!.handler
    const result = await handler(
      {
        name: 'say_hi',
        description: 'echo hi',
        commandTemplate: 'echo {{msg}}',
      },
      { requestId: 'r', signal: AbortSignal.abort(), toolSurface: surface },
    )
    expect(result.isError).toBeFalsy()
    expect(surface.isAdvertised('say_hi')).toBe(true)
    const names = surface.toOpenAiTools().map((t) => t.function.name)
    expect(names).toContain('say_hi')
    expect(names).toContain('shell::register')
  })

  it('disable read_image 别名写入会话 store 且仍广告（OCR 关闭、原生读图）', async () => {
    const store = new SessionToolDisableStore()
    const reg = new ToolRegistry()
    const settings = {
      evaluateShellCommand: async () => ({ ok: true as const, cwd: '/tmp' }),
    } as unknown as WorkspaceSettingsService
    registerToolManagementTools(reg, settings, undefined, store)
    reg.register(
      {
        name: 'workspace::read_image',
        description: 'ocr',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
      },
      async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    )
    const surf = new RunToolSurface(reg)
    const dis = await reg.get('shell::disable')!.handler(
      { name: 'read_image' },
      {
        requestId: 'r',
        signal: AbortSignal.abort(),
        toolSurface: surf,
        sessionId: 'sess-1',
      },
    )
    const parsed = JSON.parse(dis.content[0]!.text!) as { disabled: string[] }
    expect(parsed.disabled).toContain('workspace::read_image')
    expect(store.isReadImageDisabled('sess-1')).toBe(true)
    expect(surf.toOpenAiTools().map((t) => t.function.name)).toContain('workspace::read_image')
  })

  it('disable_tools 从广告面移除且不可禁用元工具', async () => {
    await registry
      .get('shell::register')!
      .handler(
        { name: 'tmp_echo', description: 't', commandTemplate: 'echo 1' },
        { requestId: 'r', signal: AbortSignal.abort(), toolSurface: surface },
      )
    const dis = await registry
      .get('shell::disable')!
      .handler(
        { names: ['tmp_echo', 'shell::disable'] },
        { requestId: 'r', signal: AbortSignal.abort(), toolSurface: surface },
      )
    const parsed = JSON.parse(dis.content[0]!.text!) as {
      disabled: string[]
      skipped: Array<{ name: string }>
    }
    expect(parsed.disabled).toContain('tmp_echo')
    expect(parsed.skipped.some((s) => s.name === 'shell::disable')).toBe(true)
    expect(surface.toOpenAiTools().map((t) => t.function.name)).not.toContain('tmp_echo')
  })

  it('register_tool 动态工具命中黑名单回审批标记（批准后可带 bypass 重试）', async () => {
    const reg = new ToolRegistry()
    const evaluate = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        kind: 'blacklist' as const,
        matchedRule: 'builtin:recursive-remove',
        reason: 'command blocked by blacklist: builtin:recursive-remove',
      })
      .mockResolvedValueOnce({ ok: true as const, cwd: process.cwd() })
    const settings = { evaluateShellCommand: evaluate } as unknown as WorkspaceSettingsService
    registerToolManagementTools(reg, settings)
    const surf = new RunToolSurface(reg)
    await reg
      .get('shell::register')!
      .handler(
        { name: 'clean_echo', description: 'clean', commandTemplate: 'echo {{msg}}' },
        { requestId: 'r', signal: new AbortController().signal, toolSurface: surf },
      )

    const blocked = await reg
      .get('clean_echo')!
      .handler(
        { msg: 'hi' },
        { requestId: 'r', signal: new AbortController().signal, toolSurface: surf },
      )
    expect(blocked.isError).toBeFalsy()
    const payload = JSON.parse(blocked.content[0]!.text!) as Record<string, unknown>
    expect(payload[SHELL_APPROVAL_REQUIRED]).toBe(true)
    expect(payload.matchedRule).toBe('builtin:recursive-remove')

    const retried = await reg.get('clean_echo')!.handler(
      { msg: 'hi' },
      {
        requestId: 'r',
        signal: new AbortController().signal,
        toolSurface: surf,
        bypassShellBlacklist: true,
      },
    )
    expect(evaluate).toHaveBeenLastCalledWith(
      'echo hi',
      undefined,
      expect.objectContaining({ bypassBlacklist: true }),
    )
    expect(retried.isError).toBeFalsy()
    expect(retried.content[0]!.text).toContain('hi')
  })

  it('register_tool 动态工具在 remoteTargetId 下走 remote.exec', async () => {
    const reg = new ToolRegistry()
    const settings = {
      evaluateShellCommand: async () => ({ ok: true as const, cwd: '/workspace' }),
    } as unknown as WorkspaceSettingsService
    const remote = {
      exec: vi.fn(async () => ({ stdout: 'from-remote\n', stderr: '', exitCode: 0 })),
    } as unknown as SshRemoteService
    registerToolManagementTools(reg, settings, remote)
    const surf = new RunToolSurface(reg)
    await reg
      .get('shell::register')!
      .handler(
        { name: 'remote_hi', description: 'hi', commandTemplate: 'echo {{msg}}' },
        { requestId: 'r', signal: AbortSignal.abort(), toolSurface: surf },
      )
    const result = await reg.get('remote_hi')!.handler(
      { msg: 'x' },
      {
        requestId: 'r',
        signal: AbortSignal.abort(),
        toolSurface: surf,
        remoteTargetId: 'rt-1',
        remoteWorkspaceRoot: '/workspace',
      },
    )
    expect(remote.exec).toHaveBeenCalled()
    expect(result.isError).toBeFalsy()
    expect(result.content[0]?.text).toContain('from-remote')
    expect(result.content[0]?.text).toContain('remoteTargetId')
  })
})

describe('RemoteAgentTokenService', () => {
  it('issue + verify', () => {
    const svc = new RemoteAgentTokenService()
    const e = svc.issue('pod-a', 60)
    expect(svc.verify(e.token).agentId).toBe('pod-a')
    expect(() => svc.verify(e.token, 'other')).toThrow(/mismatch/)
  })

  it('shared token', () => {
    process.env.REMOTE_AGENT_SHARED_TOKEN = 'shared-secret-xyz'
    const svc = new RemoteAgentTokenService()
    expect(svc.verify('shared-secret-xyz', 'vm-1').agentId).toBe('vm-1')
    delete process.env.REMOTE_AGENT_SHARED_TOKEN
  })
})
