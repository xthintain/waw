import { describe, expect, it } from 'vitest'
import { parseSshConfig } from './ssh-discover.js'

describe('parseSshConfig', () => {
  it('parses multiple Host blocks and skips Host *', () => {
    const text = `
Host github.com
  HostName github.com
  User git
  IdentityFile ~/.ssh/github.com

Host oem
  User oem
  IdentityFile ~/.ssh/oem

Host waw-remote-lab
  HostName 127.0.0.1
  User agent
  Port 22
  IdentityFile ~/.ssh/waw_remote_lab

Host *
  StrictHostKeyChecking accept-new
`
    const hosts = parseSshConfig(text, '/home/me')
    expect(hosts.map((h) => h.alias)).toEqual(['github.com', 'oem', 'waw-remote-lab'])
    expect(hosts[0]?.identityFile).toBe('/home/me/.ssh/github.com')
    expect(hosts[1]?.hostName).toBeNull()
    expect(hosts[2]?.hostName).toBe('127.0.0.1')
    expect(hosts[2]?.user).toBe('agent')
  })

  it('takes the first alias on a multi-alias Host line', () => {
    const hosts = parseSshConfig('Host a b c\n  HostName 1.2.3.4\n', '/home/me')
    expect(hosts).toHaveLength(1)
    expect(hosts[0]?.alias).toBe('a')
  })
})
