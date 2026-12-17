import { describe, expect, it } from 'vitest'
import { evaluateShellPolicy } from '../src/business/settings/shell-policy'

describe('Windows 硬编码系统禁删规则', () => {
  const policy = { whitelist: [], blacklist: [] }

  const blocked = [
    'Remove-Item -Recurse C:\\',
    'Remove-Item -Recurse C:\\Windows',
    'Remove-Item -Recurse C:\\Windows\\System32',
    'Remove-Item -Recurse "C:\\Program Files"',
    'rd /s /q C:\\ProgramData',
    'del /s /q %SystemRoot%\\System32\\*',
    'rd /s /q C:\\Users\\qthin',
    'Remove-Item -Recurse $env:USERPROFILE',
    'rm -rf /',
  ]

  it.each(blocked)('硬编码拒绝 %s', (cmd) => {
    const res = evaluateShellPolicy(cmd, policy, { family: 'win32' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.kind).toBe('forbidden')
  })

  const allowed = [
    'Remove-Item -Recurse ./dist',
    'Remove-Item -Recurse C:\\Users\\qthin\\project\\dist',
    'del /s /q C:\\tmp\\build',
    'rd /s /q target',
    'git status',
  ]

  it.each(allowed)('直接放行普通命令 %s', (cmd) => {
    expect(evaluateShellPolicy(cmd, policy, { family: 'win32' }).ok).toBe(true)
  })
})
