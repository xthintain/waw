import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSshConfig, readSshConfigTree } from './ssh-discover.js'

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
    expect(hosts[0]?.identityFile).toBe(join('/home/me', '.ssh', 'github.com'))
    expect(hosts[1]?.hostName).toBeNull()
    expect(hosts[2]?.hostName).toBe('127.0.0.1')
    expect(hosts[2]?.user).toBe('agent')
  })

  it('emits every alias on a multi-alias Host line', () => {
    // `ssh b` is as valid as `ssh a`; the settings belong to both.
    const hosts = parseSshConfig('Host a b c\n  HostName 1.2.3.4\n', '/home/me')
    expect(hosts.map((h) => h.alias)).toEqual(['a', 'b', 'c'])
    expect(hosts.every((h) => h.hostName === '1.2.3.4')).toBe(true)
  })

  it('does not apply Match settings to the preceding Host', () => {
    const text = `
Host prod
  HostName prod.example.com
  User deploy
Match host prod.example.com
  User root
  Port 2222
`
    const hosts = parseSshConfig(text, '/home/me')
    expect(hosts).toHaveLength(1)
    expect(hosts[0]).toMatchObject({ alias: 'prod', user: 'deploy', port: null })
  })

  it('splices Include files in place', () => {
    const home = mkdtempSync(join(tmpdir(), 'waw-ssh-'))
    const sshDir = join(home, '.ssh')
    mkdirSync(join(sshDir, 'config.d'), { recursive: true })
    writeFileSync(join(sshDir, 'config'), 'Include config.d/*\nHost base\n  User b\n')
    writeFileSync(join(sshDir, 'config.d', 'extra.conf'), 'Host extra\n  HostName 10.0.0.1\n')
    const warnings: string[] = []
    const text = readSshConfigTree(join(sshDir, 'config'), home, sshDir, warnings)
    const hosts = parseSshConfig(text, home)
    expect(hosts.map((h) => h.alias)).toEqual(['extra', 'base'])
    expect(warnings).toEqual([])
    rmSync(home, { recursive: true, force: true })
  })
})
