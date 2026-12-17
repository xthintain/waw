import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SHELL_BLACKLIST,
  evaluateShellPolicy,
  matchBuiltinDestructiveRule,
  matchShellGlob,
} from '../src/business/settings/shell-policy'

describe('shell-policy（硬编码系统根目录/关键位置禁删，无 HITL 拦截）', () => {
  it('DEFAULT_SHELL_BLACKLIST 默认为空', () => {
    expect(DEFAULT_SHELL_BLACKLIST).toEqual([])
  })

  it('matchShellGlob 支持通配与大小写不敏感匹配', () => {
    expect(matchShellGlob('git *', 'git status')).toBe(true)
    expect(matchShellGlob('git *', 'GIT log')).toBe(true)
    expect(matchShellGlob('ls', 'pwd')).toBe(false)
  })

  it('普通命令与工作区删除直接放行，不触发黑名单或 HITL', () => {
    const policy = { whitelist: [], blacklist: ['rm -rf *', 'del /s /q *'] }
    for (const cmd of [
      'rm -rf dist',
      'rm -rf /tmp/x',
      'rm -rf /home/alice/repo/build',
      'Remove-Item -Recurse ./dist',
      'del /s /q C:\\tmp\\out',
      'rd /s /q build',
      'sudo apt update',
      'git rm -r --cached .',
    ]) {
      expect(evaluateShellPolicy(cmd, policy, { family: 'win32' }).ok, cmd).toBe(true)
    }
  })

  it('硬编码拒绝删除系统根目录与关键位置（不可 bypass）', () => {
    const policy = { whitelist: [], blacklist: [] }
    for (const [cmd, family] of [
      ['rm -rf /', 'posix'],
      ['rm -rf /etc', 'posix'],
      ['rm -rf /usr/bin/sh', 'posix'],
      ['bash -c "echo hi && rm -rf /"', 'posix'],
      ['Remove-Item -Recurse C:\\Windows', 'win32'],
      ['rd /s /q C:\\', 'win32'],
      ['cmd /c "cd x && del /s /q C:\\Windows\\System32\\*"', 'win32'],
    ] as const) {
      expect(matchBuiltinDestructiveRule(cmd, family)?.rule, cmd).toBe(
        'builtin:forbidden-system-delete',
      )
      const res = evaluateShellPolicy(cmd, policy, { family, bypassBlacklist: true })
      expect(res.ok, cmd).toBe(false)
      if (!res.ok) expect(res.kind).toBe('forbidden')
    }
  })

  it('显式配置白名单时仍按白名单放行', () => {
    const policy = { whitelist: ['git *'], blacklist: [] }
    expect(evaluateShellPolicy('git status', policy).ok).toBe(true)
    const miss = evaluateShellPolicy('ls', policy)
    expect(miss.ok).toBe(false)
    if (!miss.ok) expect(miss.kind).toBe('whitelist')
  })
})
