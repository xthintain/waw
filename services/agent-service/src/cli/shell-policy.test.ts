// 临时探针：验证 cli/shell-policy 的 evaluateChildShellCommand 三态判定。
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  createPolicyShellExecHandler,
  evaluateChildShellCommand,
  readShellPolicyFromEnv,
} from './shell-policy'
import { SHELL_APPROVAL_REQUIRED } from '../business/settings/shell-policy'

const ROOT = resolve('/repo') // 平台自适应根（Windows 下折成盘符路径）

describe('evaluateChildShellCommand', () => {
  test('ask 模式：黑名单拦截', () => {
    const cfg = { policy: 'ask' as const, workspaceRoot: ROOT }
    const r = evaluateChildShellCommand('sudo rm -rf /', 'src', cfg)
    expect(r.ok).toBe(false)
  })

  test('ask 模式：合法命令放行且 cwd 强制 root', () => {
    const cfg = { policy: 'ask' as const, workspaceRoot: ROOT }
    const r = evaluateChildShellCommand('ls -la', 'src', cfg)
    expect(r).toEqual({ ok: true, cwd: ROOT })
  })

  test('allowCustomCwd：cwd 落根内放行', () => {
    const cfg = { policy: 'allowCustomCwd' as const, workspaceRoot: ROOT }
    const r = evaluateChildShellCommand('ls', 'src/app', cfg)
    expect(r).toEqual({ ok: true, cwd: resolve(ROOT, 'src/app') })
  })

  test('allowCustomCwd：root 与 cwd 大小写不同仍放行（win32 大小写不敏感）', () => {
    const casedRoot = process.platform === 'win32' ? ROOT.toUpperCase() : ROOT
    const cfg = { policy: 'allowCustomCwd' as const, workspaceRoot: casedRoot }
    const r = evaluateChildShellCommand('ls', resolve(ROOT, 'src/app'), cfg)
    expect(r.ok).toBe(true)
  })

  test('allowCustomCwd：cwd 越根拒绝', () => {
    const cfg = { policy: 'allowCustomCwd' as const, workspaceRoot: ROOT }
    const r = evaluateChildShellCommand('ls', '/etc', cfg)
    expect(r.ok).toBe(false)
  })

  test('whitelist(deny)：拒绝所有 shell', () => {
    const cfg = { policy: 'whitelist' as const, workspaceRoot: ROOT }
    const r = evaluateChildShellCommand('ls -la', undefined, cfg)
    expect(r.ok).toBe(false)
  })

  test('空命令拒绝', () => {
    const cfg = { policy: 'ask' as const, workspaceRoot: ROOT }
    const r = evaluateChildShellCommand('  ', undefined, cfg)
    expect(r.ok).toBe(false)
  })

  test('createPolicyShellExecHandler: ask 黑名单命中 → 返回审批 payload（非 isError）', async () => {
    const cfg = { policy: 'ask' as const, workspaceRoot: ROOT }
    const handler = createPolicyShellExecHandler(cfg)
    const result = await handler({ command: 'sudo rm -rf /' }, {
      requestId: 'r1',
      signal: new AbortController().signal,
    } as never)
    expect(result.isError).toBeUndefined()
    const text = result.content.find((c) => c.type === 'text')?.text
    const parsed = text ? JSON.parse(text) : null
    expect(parsed[SHELL_APPROVAL_REQUIRED]).toBe(true)
    expect(parsed.matchedRule).toBe('sudo *')
  })

  test('createPolicyShellExecHandler: whitelist(deny) → 硬拒绝 isError', async () => {
    const cfg = { policy: 'whitelist' as const, workspaceRoot: ROOT }
    const handler = createPolicyShellExecHandler(cfg)
    const result = await handler({ command: 'ls -la' }, {
      requestId: 'r1',
      signal: new AbortController().signal,
    } as never)
    expect(result.isError).toBe(true)
  })
})

describe('readShellPolicyFromEnv', () => {
  test('合法值透传', () => {
    expect(
      readShellPolicyFromEnv({
        WAW_SHELL_POLICY: 'whitelist',
        WAW_WS_ROOT: '/x',
      } as NodeJS.ProcessEnv),
    ).toEqual({
      policy: 'whitelist',
      workspaceRoot: '/x',
    })
  })
  test('非法值回退 ask', () => {
    expect(readShellPolicyFromEnv({ WAW_SHELL_POLICY: 'bogus' } as NodeJS.ProcessEnv).policy).toBe(
      'ask',
    )
  })
})
