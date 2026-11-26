import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import { createShellExecHandler } from '../src/business/tools/host/shell-exec.tool'
import * as runShellMod from '../src/shared/run-shell'

const ctx = { requestId: 'req-test', signal: new AbortController().signal }

describe('WorkspaceSettingsService cwd + shell_exec deny', () => {
  let dir: string
  let settingsPath: string
  let prevPath: string | undefined
  let prevRoot: string | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-settings-'))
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

  it('cwd 越界拒绝', async () => {
    const svc = new WorkspaceSettingsService()
    await svc.update({
      workspaceRoot: dir,
      shell: { whitelist: [], blacklist: [], allowCustomCwd: true },
    })
    const outside = join(tmpdir(), 'outside-waw')
    const r = await svc.evaluateShellCommand('echo ok', outside)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/cwd outside (workspaceRoot|writable roots)/)
  })

  it('cwd 与根大小写不同仍判为根内（win32 大小写不敏感）', async () => {
    const svc = new WorkspaceSettingsService()
    await svc.update({
      workspaceRoot: dir,
      shell: { whitelist: [], blacklist: [], allowCustomCwd: true },
    })
    // POSIX 大小写敏感：保持原路径；win32 改成大写以验证前缀不再按字符比较。
    const cased = process.platform === 'win32' ? dir.toUpperCase() : dir
    const r = await svc.evaluateShellCommand('echo ok', join(cased, 'sub'))
    expect(r.ok).toBe(true)
  })

  it('allowCustomCwd=false 时忽略调用方 cwd', async () => {
    const svc = new WorkspaceSettingsService()
    await svc.update({
      workspaceRoot: dir,
      shell: { whitelist: [], blacklist: [], allowCustomCwd: false },
    })
    const r = await svc.evaluateShellCommand('echo ok', join(dir, 'subdir'))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.cwd).toBe(svc.peekWorkspaceRoot())
  })

  it('shell_exec 命中黑名单返回审批标记且不 spawn', async () => {
    const svc = new WorkspaceSettingsService()
    await svc.update({
      workspaceRoot: dir,
      shell: { whitelist: [], blacklist: ['rm -rf *'], allowCustomCwd: false },
    })
    const spy = vi.spyOn(runShellMod, 'runShell')
    const handler = createShellExecHandler(svc)
    const result = await handler({ command: 'rm -rf /tmp/x' }, ctx)
    expect(result.isError).toBeFalsy()
    const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
    expect(text).toContain('__waw_shell_approval_required__')
    expect(text).toContain('rm -rf *')
    expect(spy).not.toHaveBeenCalled()
  })

  it('bypassShellBlacklist 后可执行黑名单命令', async () => {
    const svc = new WorkspaceSettingsService()
    await svc.update({
      workspaceRoot: dir,
      shell: { whitelist: [], blacklist: ['echo blocked*'], allowCustomCwd: false },
    })
    const spy = vi.spyOn(runShellMod, 'runShell').mockResolvedValue({
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      timedOut: false,
      truncated: false,
    })
    const handler = createShellExecHandler(svc)
    const denied = await handler({ command: 'echo blocked-x' }, ctx)
    expect(denied.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('__waw_shell_approval_required__'),
    })
    const allowed = await handler(
      { command: 'echo blocked-x' },
      { ...ctx, bypassShellBlacklist: true },
    )
    expect(spy).toHaveBeenCalledTimes(1)
    expect(allowed.isError).toBeFalsy()
  })
})
