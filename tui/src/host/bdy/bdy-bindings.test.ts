/**
 * The side file is the authoritative node → conversation map. If a write of it
 * drops another root's rows, a restore starts targeting a conversation that
 * belongs to a different project.
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bindingFor, bindNode, bindingsForRoot, isSessionId } from './bdy-bindings.js'

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'waw-bind-'))
}

describe('node bindings', () => {
  it('keeps rows per root and per node', async () => {
    const configDir = await tempDir()
    await bindNode(configDir, '/tmp/a', 'c1', 'session-aaaaaaaa')
    await bindNode(configDir, '/tmp/a', 'c2', 'session-bbbbbbbb')
    await bindNode(configDir, '/tmp/b', 'c1', 'session-cccccccc')

    expect(await bindingFor(configDir, '/tmp/a', 'c1')).toBe('session-aaaaaaaa')
    expect(await bindingFor(configDir, '/tmp/a', 'c2')).toBe('session-bbbbbbbb')
    expect(await bindingFor(configDir, '/tmp/b', 'c1')).toBe('session-cccccccc')
    expect(await bindingFor(configDir, '/tmp/a', 'missing')).toBeNull()
    expect(await bindingsForRoot(configDir, '/tmp/a')).toEqual({
      c1: 'session-aaaaaaaa',
      c2: 'session-bbbbbbbb',
    })
  })

  it('ignores ids that could not be a session filename', async () => {
    const configDir = await tempDir()
    await bindNode(configDir, '/tmp/a', 'c1', '../../etc/passwd')
    expect(await bindingFor(configDir, '/tmp/a', 'c1')).toBeNull()
    expect(isSessionId('../../etc/passwd')).toBe(false)
    expect(isSessionId('d5d6448e-ab85-4dc1-b41a-9662c1c5b1d7')).toBe(true)
  })

  it('reads a missing or corrupt file as an empty map', async () => {
    const configDir = await tempDir()
    expect(await bindingFor(configDir, '/tmp/a', 'c1')).toBeNull()
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(configDir, 'tree-sessions.json'), '{oops', 'utf8')
    expect(await bindingFor(configDir, '/tmp/a', 'c1')).toBeNull()
  })
})
