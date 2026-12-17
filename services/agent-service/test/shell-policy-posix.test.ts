import { describe, expect, it } from 'vitest'
import { evaluateShellPolicy } from '../src/business/settings/shell-policy'

describe('POSIX 硬编码系统禁删规则', () => {
  const policy = { whitelist: [], blacklist: [] }

  const blocked = [
    'rm -rf /',
    'rm -rf /*',
    'rm -rf /etc',
    'rm -rf /usr',
    'rm -rf /bin',
    'rm -rf /boot',
    'rm -rf /lib64',
    'rm -rf /var',
    'rm -rf /home',
    'rm -rf /home/alice',
    'rm -rf ~',
    'rm -rf $HOME',
    'sudo rm -rf /etc/passwd',
    'find /etc -delete',
  ]

  it.each(blocked)('硬编码拒绝 %s', (cmd) => {
    const res = evaluateShellPolicy(cmd, policy, { family: 'posix' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.kind).toBe('forbidden')
  })

  const allowed = [
    'rm -rf dist',
    'rm -rf /tmp/demo-run',
    'rm -rf /home/alice/project/dist',
    'sudo apt update',
    'git clean -fd',
    'echo rm -rf /',
  ]

  it.each(allowed)('直接放行普通命令 %s', (cmd) => {
    expect(evaluateShellPolicy(cmd, policy, { family: 'posix' }).ok).toBe(true)
  })
})
