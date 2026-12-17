import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Which local build gets uploaded for a remote target.
 *
 * A name that forgets the arch is not a cosmetic bug: it uploads a binary the
 * host cannot execute, and the failure arrives later as "cannot run this
 * program" from cmdbash. These cases pin the selection to the probed target,
 * and pin that the unversioned file is only ever offered to this desktop's own
 * target.
 */
type Bridge = {
  binaryNamesFor(
    os?: 'posix' | 'windows',
    info?: { osName?: string; arch?: string },
    local?: { osName: string; arch: string },
  ): string[]
  resolveControlMasterDir(platform: string, home: string): string
  multiplexArgs(platform: string, home: string): string[]
  isValidSshHost(host: unknown): boolean
  sshTargetArgs(host: string, ...rest: string[]): string[]
  scpTargetArgs(host: string, ...rest: string[]): string[]
  askpassScriptBody(platform?: string): string
  createAskpassScript(platform?: string): { dir: string; path: string }
}

const load = async (): Promise<Bridge> => (await import('./remote-bridge.mjs' as string)) as Bridge

const local = { osName: 'linux', arch: 'amd64' }

describe('remote agent binary names', () => {
  it('names both Windows arches, and offers the unversioned exe only to the desktop’s own target', async () => {
    const { binaryNamesFor } = await load()
    // The unversioned .exe is the host-target build, so a POSIX desktop never
    // offers it — it does not even exist there.
    expect(binaryNamesFor('windows', { arch: 'amd64' }, local)).toEqual([
      'waw-remote-agent-windows-amd64.exe',
    ])
    // A windows/amd64 desktop's own build is exactly that amd64 exe.
    expect(
      binaryNamesFor('windows', { arch: 'amd64' }, { osName: 'windows', arch: 'amd64' }),
    ).toEqual(['waw-remote-agent-windows-amd64.exe', 'waw-remote-agent.exe'])
    // ...but a Windows-on-ARM desktop's is arm64, so it must not be handed to an
    // amd64 remote, and it is the right fallback for an arm64 one.
    expect(
      binaryNamesFor('windows', { arch: 'amd64' }, { osName: 'windows', arch: 'arm64' }),
    ).toEqual(['waw-remote-agent-windows-amd64.exe'])
    expect(
      binaryNamesFor('windows', { arch: 'arm64' }, { osName: 'windows', arch: 'arm64' }),
    ).toEqual(['waw-remote-agent-windows-arm64.exe', 'waw-remote-agent.exe'])
    // PROCESSOR_ARCHITECTURE spellings are normalised, not passed through.
    expect(binaryNamesFor('windows', { arch: 'ARM64' }, local)[0]).toBe(
      'waw-remote-agent-windows-arm64.exe',
    )
  })

  it('targets the POSIX OS/arch it probed, never another arch', async () => {
    const { binaryNamesFor } = await load()
    expect(binaryNamesFor('posix', { osName: 'linux', arch: 'amd64' }, local)).toEqual([
      'waw-remote-agent-linux-amd64',
      'waw-remote-agent',
    ])
    expect(binaryNamesFor('posix', { osName: 'linux', arch: 'arm64' }, local)).toEqual([
      'waw-remote-agent-linux-arm64',
    ])
    expect(binaryNamesFor('posix', { osName: 'darwin', arch: 'arm64' }, local)).toEqual([
      'waw-remote-agent-darwin-arm64',
    ])
  })

  it('falls back to this desktop target only when the probe said nothing', async () => {
    const { binaryNamesFor } = await load()
    expect(binaryNamesFor('posix', {}, local)).toEqual([
      'waw-remote-agent-linux-amd64',
      'waw-remote-agent',
    ])
    expect(binaryNamesFor('posix', { arch: 'x86_64' }, local)[0]).toBe(
      'waw-remote-agent-linux-amd64',
    )
  })
})

/**
 * The SSH control socket, which is the one part of the bridge macOS and Windows
 * each break in their own way: macOS caps `sockaddr_un.sun_path` at 104 bytes,
 * and Windows OpenSSH has no control sockets at all.
 */
describe('ssh multiplexing', () => {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'u'

  it('moves the control socket to a private random /tmp dir when the macOS path cannot fit', async () => {
    const { resolveControlMasterDir } = await load()
    // A long account name is what used to fail every ssh call: ~/.waw/ssh-cm/
    // <40-char hash> leaves no room for OpenSSH's own suffix under 104 bytes.
    // The fallback must not be a predictable shared name another local user
    // could pre-create to hijack the socket.
    const longHome = '/Users/avery.very.long.account.name.here'
    const dir = resolveControlMasterDir('darwin', longHome)
    expect(dir).toMatch(new RegExp(`^/tmp/waw-cm-${uid}-[0-9a-f]{16}$`))
    expect(dir).not.toBe(`/tmp/waw-cm-${uid}`)
    expect(resolveControlMasterDir('darwin', longHome)).toBe(dir)
    // A short home still fits, and Linux is not capped at all — stay put.
    expect(resolveControlMasterDir('darwin', '/home/u')).toBe(join('/home/u', '.waw', 'ssh-cm'))
    expect(resolveControlMasterDir('linux', longHome)).toBe(join(longHome, '.waw', 'ssh-cm'))
  })

  it('asks Windows OpenSSH for no control socket at all', async () => {
    const { multiplexArgs } = await load()
    expect(multiplexArgs('win32', 'C:\\Users\\alice')).toEqual(['-o', 'ConnectTimeout=15'])
  })

  it('points ControlPath at the directory it resolved, and creates it', async () => {
    const { multiplexArgs } = await load()
    const home = mkdtempSync(join(tmpdir(), 'waw-cm-'))
    try {
      const dir = join(home, '.waw', 'ssh-cm')
      expect(multiplexArgs('linux', home)).toContain(`ControlPath=${dir}/%C`)
      expect(existsSync(dir)).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

/**
 * Host validation and argv shape: a destination that starts with `-` would be
 * parsed by ssh as an option, and `--` ends option parsing before the host.
 */
describe('ssh host validation and argv', () => {
  it('accepts host/user/IPv6 forms and rejects option-like or malformed hosts', async () => {
    const { isValidSshHost } = await load()
    for (const host of ['edge', 'user@example.com', 'example.com:2222', '[::1]', '2001:db8::1']) {
      expect(isValidSshHost(host), host).toBe(true)
    }
    for (const host of [
      '',
      ' host',
      'host ',
      'host\nother',
      'host\rother',
      '-oProxyCommand=id',
      'host;id',
      'user@host name',
      'host$(id)',
      null,
      42,
    ]) {
      expect(isValidSshHost(host), String(host)).toBe(false)
    }
  })

  it('puts `--` before the host and keeps remote args after it', async () => {
    const { sshTargetArgs } = await load()
    const args = sshTargetArgs('user@example.com', 'printf', 'ok')
    const dashDash = args.indexOf('--')
    expect(dashDash).toBeGreaterThan(-1)
    expect(args.slice(dashDash)).toEqual(['--', 'user@example.com', 'printf', 'ok'])
    expect(() => sshTargetArgs('-oProxyCommand=id')).toThrow(/invalid ssh host/)
    expect(() => sshTargetArgs('host with space')).toThrow(/invalid ssh host/)
  })

  it('puts `--` before scp hosts and validates the destination (SEC-034)', async () => {
    const { scpTargetArgs } = await load()
    const args = scpTargetArgs('user@example.com', '/local/bin', 'user@example.com:/tmp/x')
    const dashDash = args.indexOf('--')
    expect(dashDash).toBeGreaterThan(-1)
    expect(args.slice(dashDash)).toEqual([
      '--',
      'user@example.com',
      '/local/bin',
      'user@example.com:/tmp/x',
    ])
    expect(() => scpTargetArgs('-oProxyCommand=id', '/local', 'x')).toThrow(/invalid ssh host/)
    expect(() => scpTargetArgs('host;id', '/local', 'x')).toThrow(/invalid ssh host/)
  })

  it('never interpolates the passphrase into the askpass script and keeps it private', async () => {
    const { askpassScriptBody, createAskpassScript } = await load()
    const winScript = askpassScriptBody('win32')
    expect(winScript).not.toContain('%WAW_SSH_ASKPASS_PASS%')
    expect(winScript).toContain('process.env.WAW_SSH_ASKPASS_PASS')
    const shScript = askpassScriptBody('linux')
    expect(shScript).toContain('$WAW_SSH_ASKPASS_PASS')
    expect(shScript).not.toContain('%WAW_SSH_ASKPASS_PASS%')

    const script = createAskpassScript('linux')
    try {
      expect(script.dir.startsWith(tmpdir())).toBe(true)
      expect(script.dir.split(/[\\/]/).pop()).toMatch(/^waw-askpass-/)
      expect(existsSync(script.path)).toBe(true)
      expect(readFileSync(script.path, 'utf8')).toBe(shScript)
      if (process.platform !== 'win32') {
        expect(statSync(script.dir).mode & 0o777).toBe(0o700)
        expect(statSync(script.path).mode & 0o777).toBe(0o700)
      }
    } finally {
      rmSync(script.dir, { recursive: true, force: true })
    }
  })
})

describe('local binary target/path hardening (SEC-016)', () => {
  it('rejects path traversal in remote os/arch', async () => {
    const mod = (await import('./remote-bridge.mjs' as string)) as Bridge & {
      localBinary(os?: 'posix' | 'windows', info?: { osName?: string; arch?: string }): string
    }
    expect(() => mod.localBinary('posix', { osName: '../../.ssh/id_rsa', arch: 'amd64' })).toThrow(
      /invalid remote os/,
    )
    expect(() => mod.localBinary('posix', { osName: 'linux', arch: '../../.ssh/id_rsa' })).toThrow(
      /invalid remote arch/,
    )
    expect(() => mod.localBinary('posix', { osName: 'linux', arch: 'mips' })).toThrow(
      /invalid remote arch/,
    )
  })

  it('finds a sidecar in the bundled resource bin', async () => {
    const mod = (await import('./remote-bridge.mjs' as string)) as Bridge & {
      localBinary(os?: 'posix' | 'windows', info?: { osName?: string; arch?: string }): string
    }
    const dir = mkdtempSync(join(tmpdir(), 'waw-bridge-res-'))
    const resources = join(dir, 'resources')
    const bin = join(resources, 'bin')
    mkdirSync(bin, { recursive: true })
    const binary = join(bin, 'waw-remote-agent-darwin-amd64')
    writeFileSync(binary, 'binary')
    const previousResources = process.env.WAW_RESOURCES_DIR
    const previousAgent = process.env.WAW_REMOTE_AGENT_BIN
    delete process.env.WAW_REMOTE_AGENT_BIN
    process.env.WAW_RESOURCES_DIR = resources
    try {
      expect(mod.localBinary('posix', { osName: 'darwin', arch: 'amd64' })).toBe(
        realpathSync(binary),
      )
    } finally {
      if (previousResources === undefined) delete process.env.WAW_RESOURCES_DIR
      else process.env.WAW_RESOURCES_DIR = previousResources
      if (previousAgent === undefined) delete process.env.WAW_REMOTE_AGENT_BIN
      else process.env.WAW_REMOTE_AGENT_BIN = previousAgent
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a binary override outside the allowed local directories', async () => {
    const mod = (await import('./remote-bridge.mjs' as string)) as Bridge & {
      localBinary(os?: 'posix' | 'windows', info?: { osName?: string; arch?: string }): string
    }
    const dir = mkdtempSync(join(tmpdir(), 'waw-bridge-sec-'))
    const outside = join(dir, 'secret.txt')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(outside, 'secret')
    const previous = process.env.WAW_REMOTE_AGENT_BIN
    process.env.WAW_REMOTE_AGENT_BIN = outside
    try {
      expect(() => mod.localBinary('posix', { osName: 'linux', arch: 'amd64' })).toThrow(
        /outside allowed directories/,
      )
    } finally {
      if (previous === undefined) delete process.env.WAW_REMOTE_AGENT_BIN
      else process.env.WAW_REMOTE_AGENT_BIN = previous
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
