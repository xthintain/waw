// 本机 spawn 与 scp 上传的二进制选择：win32 的 .exe 绝不能上传给 Linux 远端。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  defaultRemoteAgentBases,
  resolveLocalRemoteAgentBin,
  resolveUploadRemoteAgentBin,
  uploadRemoteAgentMissingMessage,
} from '../src/business/remote/remote-agent-binary'

const ENV_KEYS = ['WAW_REMOTE_AGENT_BIN', 'WAW_REMOTE_AGENT_LINUX_BIN'] as const

describe('remote-agent-binary', () => {
  let dir: string
  let base: string
  const saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-remote-bin-'))
    base = join(dir, 'waw-remote-agent')
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('本机 spawn 在 win32 优先同名 .exe，其它平台用无后缀', () => {
    writeFileSync(base, 'posix')
    writeFileSync(`${base}.exe`, 'win32')
    const expected = process.platform === 'win32' ? `${base}.exe` : base
    expect(resolveLocalRemoteAgentBin([base])).toBe(expected)
  })

  it('上传优先选带目标名的 Linux 交叉产物，即使只有 .exe 也不回退', () => {
    writeFileSync(`${base}.exe`, 'win32')
    const upload = resolveUploadRemoteAgentBin([base])
    expect(upload).toBe(`${base}-linux-amd64`)
    expect(upload.endsWith('.exe')).toBe(false)
  })

  // 无后缀的那份是**本机目标**产物：只有 linux/amd64 宿主上它才是 Linux 二进制。
  // 其它宿主（macOS = Mach-O、arm64 Linux = arm64）绝不能把它当上传候选。
  it('没有带目标名的产物时，只有 linux/amd64 宿主才回退无后缀', () => {
    writeFileSync(base, 'host-target')
    writeFileSync(`${base}.exe`, 'win32')
    const hostIsLinuxAmd64 = process.platform === 'linux' && process.arch === 'x64'
    expect(resolveUploadRemoteAgentBin([base])).toBe(
      hostIsLinuxAmd64 ? base : `${base}-linux-amd64`,
    )
  })

  it('带目标名的产物优先于无后缀（前者才是目标明确的交叉产物）', () => {
    writeFileSync(base, 'posix')
    writeFileSync(`${base}-linux-amd64`, 'linux')
    expect(resolveUploadRemoteAgentBin([base])).toBe(`${base}-linux-amd64`)
  })

  it.skipIf(process.platform === 'win32')(
    '非 win32：上传回退到 WAW_REMOTE_AGENT_BIN（同平台产物）',
    () => {
      const custom = join(dir, 'custom-agent')
      writeFileSync(custom, 'posix')
      process.env.WAW_REMOTE_AGENT_BIN = custom
      expect(resolveUploadRemoteAgentBin([base])).toBe(resolve(custom))
    },
  )

  // win32 的本机产物是 .exe：它绝不能上传给 Linux 远端。
  it.skipIf(process.platform !== 'win32')(
    'win32：WAW_REMOTE_AGENT_BIN 指向 .exe 时不用于上传',
    () => {
      writeFileSync(`${base}.exe`, 'win32')
      process.env.WAW_REMOTE_AGENT_BIN = `${base}.exe`
      expect(resolveLocalRemoteAgentBin([base])).toBe(resolve(`${base}.exe`))
      expect(resolveUploadRemoteAgentBin([base])).toBe(`${base}-linux-amd64`)
    },
  )

  it.skipIf(process.platform !== 'win32')(
    'win32：WAW_REMOTE_AGENT_BIN 指向无后缀交叉产物时用于上传',
    () => {
      const linux = join(dir, 'linux-agent')
      process.env.WAW_REMOTE_AGENT_BIN = linux
      expect(resolveUploadRemoteAgentBin([base])).toBe(resolve(linux))
    },
  )

  it('WAW_REMOTE_AGENT_LINUX_BIN 覆盖上传路径', () => {
    const linux = join(dir, 'linux-agent')
    process.env.WAW_REMOTE_AGENT_LINUX_BIN = linux
    expect(resolveUploadRemoteAgentBin([base])).toBe(resolve(linux))
  })

  it('缺失提示给出构建 linux/amd64 的方法且不指向 .exe', () => {
    const msg = uploadRemoteAgentMissingMessage(base)
    expect(msg).toContain('WAW_REMOTE_TARGETS')
    expect(msg).toContain('linux/amd64')
    expect(msg).toContain('WAW_REMOTE_AGENT_LINUX_BIN')
    expect(msg).not.toContain('.exe')
  })

  // 回归：agent-service 的标准启动 cwd 是 services/agent-service，旧候选假设 cwd=仓库根，
  // 导致已构建的二进制也 existsSync 不到。
  it('默认候选能从 services/agent-service 启动解析到仓库根产物', () => {
    const repo = mkdtempSync(join(tmpdir(), 'waw-repo-root-'))
    writeFileSync(join(repo, 'pnpm-workspace.yaml'), 'packages: []\n')
    mkdirSync(join(repo, 'native', 'waw-remote-agent', 'dist'), { recursive: true })
    const serviceDir = join(repo, 'services', 'agent-service')
    mkdirSync(serviceDir, { recursive: true })

    const bases = defaultRemoteAgentBases(
      serviceDir,
      join(serviceDir, 'dist', 'business', 'remote'),
    )
    expect(bases[0]).toBe(join(repo, 'native', 'waw-remote-agent', 'dist', 'waw-remote-agent'))

    rmSync(repo, { recursive: true, force: true })
  })
})
