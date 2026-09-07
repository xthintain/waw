// win32 专属黑名单规则的平台门控测试（仅 Windows 跑；POSIX 规则仍通用）。
// 移植自 agent-service@8cce5c34 test/shell-policy-win32.test.ts（fork）。
import { describe, expect, test } from 'vitest'
import { DEFAULT_SHELL_BLACKLIST, evaluateShellPolicy } from '../src/agent/tools/shell-policy.js'

const isWin = process.platform === 'win32'

describe.skipIf(!isWin)('DEFAULT_SHELL_BLACKLIST win32 扩展', () => {
  const blocked: Array<[string, string]> = [
    ['format C:', 'format *'],
    ['diskpart /s cleanup.txt', 'diskpart*'],
    ['del /s /q C:\\tmp\\*', 'del /s /q *'],
    ['del /q /s src', 'del /q /s *'],
    ['rd /s /q C:\\tmp', 'rd /s /q *'],
    ['rmdir /q /s C:\\tmp', 'rmdir /q /s *'],
    ['Remove-Item -Recurse C:\\tmp', 'Remove-Item -Recurse *'],
    ['reg delete HKLM\\Software\\x /f', 'reg delete *'],
  ]
  test.each(blocked)('拦截 %s → %s', (command, rule) => {
    const r = evaluateShellPolicy(command, { whitelist: [], blacklist: DEFAULT_SHELL_BLACKLIST })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.matchedRule).toBe(rule)
  })

  test('普通命令不受误伤', () => {
    expect(
      evaluateShellPolicy('dir C:\\work', { whitelist: [], blacklist: DEFAULT_SHELL_BLACKLIST }),
    ).toEqual({ ok: true })
  })

  test('POSIX 规则在 win32 同样生效（rm -rf）', () => {
    const r = evaluateShellPolicy('rm -rf C:\\tmp', {
      whitelist: [],
      blacklist: DEFAULT_SHELL_BLACKLIST,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.matchedRule).toBe('rm -rf *')
  })
})
