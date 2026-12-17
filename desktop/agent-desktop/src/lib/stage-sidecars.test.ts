import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { stageSidecars } from '../../scripts/stage-sidecars.mjs'

const roots: string[] = []

function fixtureRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'waw-sidecars-'))
  roots.push(repo)
  return repo
}

function put(repo: string, rel: string, content: string): void {
  const path = join(repo, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // best effort cleanup
    }
  }
})

describe('stage-sidecars packaging (F17)', () => {
  it('stages required sidecars, optional waw-doc and cross-target remote agents', () => {
    const repo = fixtureRepo()
    const dest = join(repo, 'out', 'bin')
    put(repo, 'native/bdy-core/dist/bdy-core.exe', 'bdy')
    put(repo, 'native/waw-remote-agent/dist/waw-remote-agent.exe', 'agent')
    put(repo, 'native/waw-remote-agent/dist/waw-remote-agent-linux-amd64', 'agent-linux')
    put(repo, 'native/waw-tools/dist/waw-tools.exe', 'tools')
    put(repo, 'native/waw-doc/dist/waw-doc.exe', 'doc')
    // Unrelated files must not be copied.
    put(repo, 'native/waw-remote-agent/dist/unrelated.txt', 'nope')

    const result = stageSidecars({
      repo,
      destDir: dest,
      platform: 'win32',
      env: {},
      log: () => {},
    })

    for (const name of [
      'bdy-core.exe',
      'waw-remote-agent.exe',
      'waw-tools.exe',
      'waw-doc.exe',
      'waw-remote-agent-linux-amd64',
    ]) {
      expect(existsSync(join(dest, name)), name).toBe(true)
    }
    expect(existsSync(join(dest, 'unrelated.txt'))).toBe(false)
    expect(readFileSync(join(dest, 'bdy-core.exe'), 'utf8')).toBe('bdy')
    expect(result.files.map((file: { name: string }) => file.name)).toContain('bdy-core.exe')
  })

  it('skips optional waw-doc when not built', () => {
    const repo = fixtureRepo()
    const dest = join(repo, 'out', 'bin')
    put(repo, 'native/bdy-core/dist/bdy-core', 'bdy')
    put(repo, 'native/waw-remote-agent/dist/waw-remote-agent', 'agent')
    put(repo, 'native/waw-tools/dist/waw-tools', 'tools')

    const result = stageSidecars({
      repo,
      destDir: dest,
      platform: 'linux',
      env: {},
      log: () => {},
    })

    expect(existsSync(join(dest, 'waw-doc'))).toBe(false)
    expect(result.files.map((file: { name: string }) => file.name).sort()).toEqual([
      'bdy-core',
      'waw-remote-agent',
      'waw-tools',
    ])
  })

  it('fails when a required sidecar is missing', () => {
    const repo = fixtureRepo()
    const dest = join(repo, 'out', 'bin')
    put(repo, 'native/bdy-core/dist/bdy-core.exe', 'bdy')
    put(repo, 'native/waw-tools/dist/waw-tools.exe', 'tools')

    expect(() =>
      stageSidecars({ repo, destDir: dest, platform: 'win32', env: {}, log: () => {} }),
    ).toThrow(/waw-remote-agent/)
  })
})
