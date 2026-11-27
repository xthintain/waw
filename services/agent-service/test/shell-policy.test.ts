import { describe, expect, it } from 'vitest'
import {
  evaluateShellPolicy,
  matchBuiltinDestructiveRule,
  matchShellGlob,
} from '../src/business/settings/shell-policy'

describe('matchShellGlob', () => {
  it('整行 * 通配且大小写不敏感', () => {
    expect(matchShellGlob('git *', 'git status')).toBe(true)
    expect(matchShellGlob('Git *', 'git STATUS')).toBe(true)
    expect(matchShellGlob('ls *', 'pwd')).toBe(false)
    expect(matchShellGlob('sudo', 'sudo')).toBe(true)
    expect(matchShellGlob('sudo *', 'sudo apt')).toBe(true)
  })
})

describe('evaluateShellPolicy (方案 C)', () => {
  it('白名单为空时仅黑名单拦截', () => {
    expect(evaluateShellPolicy('ls -la', { whitelist: [], blacklist: ['rm -rf *'] })).toEqual({
      ok: true,
    })
    expect(
      evaluateShellPolicy('rm -rf /tmp/x', { whitelist: [], blacklist: ['rm -rf *'] }),
    ).toEqual({
      ok: false,
      kind: 'blacklist',
      matchedRule: 'rm -rf *',
      reason: 'command blocked by blacklist: rm -rf *',
    })
  })

  it('白名单非空时必须命中白名单', () => {
    const policy = { whitelist: ['git *', 'ls *'], blacklist: [] as string[] }
    expect(evaluateShellPolicy('git status', policy)).toEqual({ ok: true })
    expect(evaluateShellPolicy('pwd', policy)).toEqual({
      ok: false,
      kind: 'whitelist',
      reason: 'command not allowed by whitelist',
    })
  })

  it('黑名单覆盖白名单命中', () => {
    const policy = {
      whitelist: ['sudo *', 'git *'],
      blacklist: ['sudo *'],
    }
    expect(evaluateShellPolicy('sudo apt', policy)).toEqual({
      ok: false,
      kind: 'blacklist',
      matchedRule: 'sudo *',
      reason: 'command blocked by blacklist: sudo *',
    })
    expect(evaluateShellPolicy('git status', policy)).toEqual({ ok: true })
  })

  it('bypassBlacklist 跳过黑名单仍受白名单约束', () => {
    const policy = { whitelist: ['sudo *'], blacklist: ['sudo *'] }
    expect(evaluateShellPolicy('sudo apt', policy, { bypassBlacklist: true })).toEqual({ ok: true })
    expect(evaluateShellPolicy('rm -rf /', policy, { bypassBlacklist: true })).toEqual({
      ok: false,
      kind: 'whitelist',
      reason: 'command not allowed by whitelist',
    })
  })

  it('空命令拒绝', () => {
    expect(evaluateShellPolicy('  ', { whitelist: [], blacklist: [] })).toEqual({
      ok: false,
      kind: 'empty',
      reason: 'command is empty',
    })
  })
})

describe('内置破坏性规则：glob 表达不了的拼写', () => {
  // 整行 glob 只能写死一种拼写；参数换位置、缩写、别名、包在 cmd /c 里都得认。
  const blockedWin32: Array<[string, string]> = [
    ['Remove-Item -Recurse C:\\tmp', 'builtin:recursive-remove'],
    ['remove-item C:\\tmp -recurse', 'builtin:recursive-remove'],
    ['Remove-Item -r C:\\tmp', 'builtin:recursive-remove'],
    ['Remove-Item -Recurse:$true C:\\tmp', 'builtin:recursive-remove'],
    ['ri -Recurse C:\\tmp', 'builtin:recursive-remove'],
    ['rd /s C:\\tmp', 'builtin:recursive-remove'],
    ['del /s C:\\tmp\\*', 'builtin:recursive-remove'],
    ['del /f /s /q C:\\tmp\\*', 'builtin:recursive-remove'],
    ['erase /s C:\\tmp', 'builtin:recursive-remove'],
    ['rmdir /s /q C:\\tmp', 'builtin:recursive-remove'],
    ['cmd /c del /s /q C:\\tmp\\*', 'builtin:recursive-remove'],
    ['cmd /k del /s /q C:\\tmp\\*', 'builtin:recursive-remove'],
    ['pwsh -NoProfile -Command "Remove-Item -Recurse C:\\tmp"', 'builtin:recursive-remove'],
    // 包装里是一整段脚本：必须再切一次段，否则只看得到第一个词 cd/echo。
    ['pwsh -NoProfile -Command "cd x; Remove-Item -Recurse C:\\tmp"', 'builtin:recursive-remove'],
    ['cmd /c "cd x && del /s /q *"', 'builtin:recursive-remove'],
    ['cmd /c "echo O\'Brien && del /s /q *"', 'builtin:recursive-remove'],
    // cmd.exe 不把 `'` 当引号：落单的撇号不能让后面的 && 消失。
    ["cd C:\\Users\\O'Brien && del /s /q *", 'builtin:recursive-remove'],
    // 合并短参数 -lc / -ec 与单独的 -c 一样是「执行这段脚本」。
    ['bash -lc "rm -rf /tmp/x"', 'builtin:recursive-remove'],
    ['sh -ec "rm -rf /tmp/x"', 'builtin:recursive-remove'],
    ['bash -c "echo hi && rm -rf /tmp/x"', 'builtin:recursive-remove'],
    // 长参数不含 c 干扰：真正的 -Command 标记在更后面也要找到。
    [
      'pwsh -ConfigurationName Microsoft.Exchange -Command "Remove-Item -Recurse C:\\tmp"',
      'builtin:recursive-remove',
    ],
    ['cd build && del /s /q *', 'builtin:recursive-remove'],
    ['Format-Volume -DriveLetter D', 'builtin:disk-destructive'],
    ['Clear-Disk -Number 1 -RemoveData', 'builtin:disk-destructive'],
    ['takeown /f C:\\Windows\\System32 /r', 'builtin:takeown'],
  ]
  it.each(blockedWin32)('win32 拦截 %s', (command, rule) => {
    expect(matchBuiltinDestructiveRule(command, 'win32')?.rule).toBe(rule)
  })

  const allowedWin32 = [
    'Remove-Item C:\\tmp\\a.txt',
    'Get-ChildItem -Recurse C:\\work',
    'git rm -r --cached .',
    'dir C:\\work',
    'echo del /s /q x',
    'npm run build',
    'cmd /c dir',
    'pwsh -NoProfile -Command "Get-ChildItem -Recurse C:\\work"',
    'bash -lc "echo hi"',
    'echo "it\'s fine" && dir',
  ]
  it.each(allowedWin32)('win32 不误伤 %s', (command) => {
    expect(matchBuiltinDestructiveRule(command, 'win32')).toBeNull()
  })

  it('rm 在任何平台都按 POSIX 拼写认递归参数（顺序与合并都算）', () => {
    for (const command of [
      'rm --recursive build',
      'rm -f -r build',
      'rm -Rv build',
      'rm -r build',
    ]) {
      expect(matchBuiltinDestructiveRule(command, 'posix')?.rule, command).toBe(
        'builtin:recursive-remove',
      )
      expect(matchBuiltinDestructiveRule(command, 'win32')?.rule, command).toBe(
        'builtin:recursive-remove',
      )
    }
  })

  it('POSIX 族的包装脚本也一样剥壳再切段', () => {
    for (const command of [
      'bash -c "echo hi && rm -rf /tmp/x"',
      "bash -lc 'rm -rf /tmp/x'",
      "sh -ec 'rm -rf /tmp/x'",
      "zsh -ic 'rm -rf /tmp/x'",
    ]) {
      expect(matchBuiltinDestructiveRule(command, 'posix')?.rule, command).toBe(
        'builtin:recursive-remove',
      )
    }
    expect(matchBuiltinDestructiveRule('bash -lc "git status"', 'posix')).toBeNull()
    // 长参数不是脚本标记：不能因为它含 c 就当 -c 处理。
    expect(
      matchBuiltinDestructiveRule('pwsh -ConfigurationName Microsoft.Exchange', 'posix'),
    ).toBeNull()
  })

  it('POSIX 族不认 Windows 的动词与磁盘 cmdlet', () => {
    expect(matchBuiltinDestructiveRule('rm build/a.txt', 'posix')).toBeNull()
    expect(matchBuiltinDestructiveRule('git rm -r --cached .', 'posix')).toBeNull()
    expect(matchBuiltinDestructiveRule('del /s x', 'posix')).toBeNull()
    expect(matchBuiltinDestructiveRule('Format-Volume -DriveLetter D', 'posix')).toBeNull()
  })

  it('evaluateShellPolicy 把内置规则当黑名单命中，HITL 可越权', () => {
    const policy = { whitelist: [] as string[], blacklist: [] as string[] }
    const blocked = evaluateShellPolicy('del /s C:\\tmp', policy, { family: 'win32' })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.kind).toBe('blacklist')
      expect(blocked.matchedRule).toBe('builtin:recursive-remove')
    }
    expect(
      evaluateShellPolicy('del /s C:\\tmp', policy, { family: 'win32', bypassBlacklist: true }),
    ).toEqual({ ok: true })
  })
})
