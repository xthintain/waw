import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RemotePrimitives } from '../../agent/remote/routing.js'
import { remoteSpecIo } from './io.js'
import { createSpecService } from './service.js'

/**
 * Primitives backed by a real directory, so the spec service exercises the same
 * contract the Go worker implements: stat, read, write(mkdir), list_dir, exec.
 */
function primitives(calls: string[]): RemotePrimitives {
  return {
    async exec(command) {
      calls.push(command)
      // The service only shells out to create a directory (and the adapter's rm,
      // unused). The root here is a native temp path, so a Windows host asks for
      // the PowerShell flavor; accept both spellings.
      const match =
        /^mkdir -p -- '(.+)'$/.exec(command) ??
        /^\[IO\.Directory\]::CreateDirectory\('(.+)'\) \| Out-Null$/.exec(command)
      if (!match) return { stdout: '', stderr: 'unexpected command', exitCode: 1 }
      await mkdir(match[1]!, { recursive: true })
      return { stdout: '', stderr: '', exitCode: 0 }
    },
    async readFile(path) {
      calls.push(`read:${path}`)
      return readFile(path, 'utf8')
    },
    async writeFile(path, content, opts) {
      calls.push(`write:${path}`)
      if (opts?.mkdir !== false) await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content, 'utf8')
      return { path }
    },
    async stat(path) {
      const st = await stat(path)
      return {
        path,
        size: st.size,
        isDir: st.isDirectory(),
        mode: '',
        modTime: st.mtime.toISOString(),
      }
    },
    async listDir(path) {
      const entries = await readdir(path, { withFileTypes: true })
      return {
        path,
        entries: entries.map((entry) => ({
          name: entry.name,
          isDir: entry.isDirectory(),
        })),
      }
    },
    async startJob() {
      throw new Error('jobs are not used by spec')
    },
    async jobOutput() {
      throw new Error('jobs are not used by spec')
    },
    async jobKill() {},
  }
}

describe('spec on a remote workspace', () => {
  it('creates, indexes and edits every artifact through the remote primitives', async () => {
    const root = await mkdtemp(join(tmpdir(), 'waw-spec-remote-'))
    const calls: string[] = []
    const service = createSpecService(root, remoteSpecIo(primitives(calls), root))

    const created = await service.create({ name: 'remote feature', description: 'demo' })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const id = created.feature.id
    expect(calls.some((call) => call.startsWith('write:'))).toBe(true)
    expect(existsSync(join(root, 'specs', id, 'spec.md'))).toBe(true)

    const plan = await service.write({
      feature: id,
      artifact: 'plan',
      mode: 'overwrite',
      content: '# 实施计划\n\n## 目标\n把 spec 写到远端。',
    })
    expect(plan.ok).toBe(true)

    const read = await service.read({ feature: id, artifact: 'plan', section: '目标' })
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.text).toContain('把 spec 写到远端')

    const tasks = await service.write({
      feature: id,
      artifact: 'tasks',
      mode: 'overwrite',
      stage: 'tasks',
      content: '# 任务\n\n- [ ] T001 写远端 spec\n- [ ] T002 复查',
    })
    expect(tasks.ok).toBe(true)
    const toggled = await service.toggleTask({ feature: id, taskId: 'T001' })
    expect(toggled.ok).toBe(true)
    if (toggled.ok) expect(toggled).toMatchObject({ total: 2, remaining: 1 })

    const contract = await service.writeContract({
      feature: id,
      file: 'http-api.md',
      content: '# API\n\nGET /x',
    })
    expect(contract.ok).toBe(true)
    expect(existsSync(join(root, 'specs', id, 'contracts', 'http-api.md'))).toBe(true)

    const index = await service.index()
    expect(index.ok).toBe(true)
    if (index.ok && 'features' in index.index) {
      expect(index.index.features.map((feature) => feature.id)).toEqual([id])
      expect(index.index.features[0]?.stage).toBe('implement')
    }
  })

  it('refuses a path outside the remote workspace instead of reading it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'waw-spec-remote-'))
    const io = remoteSpecIo(primitives([]), root)
    await expect(io.read('/etc/passwd')).rejects.toThrow(/越出远端工作区/)
  })
})
