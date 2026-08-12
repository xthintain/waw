import { describe, expect, it } from 'vitest'
import { evaluateShellPolicy, matchShellGlob } from '../src/business/settings/shell-policy'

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
