// shell::exec 策略门测试：三态判定（ask/allowCustomCwd/whitelist）+ 黑名单→HITL payload。
// 移植自 agent-service@8cce5c34 src/cli/shell-policy.test.ts（fork 合并进 shell.tool.ts）。
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  createPolicyShellExecHandler,
  evaluateChildShellCommand,
  readShellPolicyFromEnv,
} from '../src/agent/tools/shell.tool.js'
import { SHELL_APPROVAL_REQUIRED } from '../src/agent/tools/shell-policy.js'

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
})

describe('createPolicyShellExecHandler（策略门 → HITL）', () => {
  test('ask 黑名单命中 → 返回审批 payload（非 isError，由 runner 转 HITL）', async () => {
    const cfg = { policy: 'ask' as const, workspaceRoot: ROOT }
    const handler = createPolicyShellExecHandler(cfg)
    const result = await handler({ command: 'sudo rm -rf /' }, {
      requestId: 'r1',
      signal: new AbortController().signal,
    } as never)
    expect(result.isError).toBeUndefined()
    const text = result.content.find((c) => c.type === 'text')?.text
    const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null
    expect(parsed?.[SHELL_APPROVAL_REQUIRED]).toBe(true)
    expect(parsed?.matchedRule).toBe('sudo *')
  })

  test('whitelist(deny) → 硬拒绝 isError', async () => {
    const cfg = { policy: 'whitelist' as const, workspaceRoot: ROOT }
    const handler = createPolicyShellExecHandler(cfg)
    const result = await handler({ command: 'ls -la' }, {
      requestId: 'r1',
      signal: new AbortController().signal,
    } as never)
    expect(result.isError).toBe(true)
  })

  test('空命令 isError', async () => {
    const handler = createPolicyShellExecHandler({ policy: 'ask', workspaceRoot: ROOT })
    const result = await handler({}, {
      requestId: 'r1',
      signal: new AbortController().signal,
    } as never)
    expect(result.isError).toBe(true)
  })
})

describe('readShellPolicyFromEnv', () => {
  test('合法值透传', () => {
    expect(readShellPolicyFromEnv({ WAW_SHELL_POLICY: 'whitelist', WAW_WS_ROOT: '/x' })).toEqual({
      policy: 'whitelist',
      workspaceRoot: '/x',
    })
  })
  test('非法值回退 ask', () => {
    expect(readShellPolicyFromEnv({ WAW_SHELL_POLICY: 'bogus' }).policy).toBe('ask')
  })
})
