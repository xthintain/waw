/**
 * Opening a saved conversation must also move its WORKSPACE.
 *
 * The header records the directory the session last ran in. Restoring only the
 * transcript leaves the tools on the process root, so a session from project A
 * opened while waw runs in B would read and write B's files — the picture says
 * one project, the side effects touch another. This pins the rebind, and pins
 * its limit: a recorded directory that does not exist on THIS machine (a remote
 * session's header, a moved project) must not be bound.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSession } from '../src/local/history.js'
import { kernelFeed } from '../src/feed/feed.js'
import {
  clearSessionWorkspaces,
  getSessionWorkspace,
  localWorkspace,
  setSessionWorkspace,
} from '../src/agent/session-workspace.js'
import { canonicalRoot } from '../src/local/session-scope.js'
import type { SessionFile } from '../src/local/history.js'

const made: string[] = []
const prevCfg = process.env.TUI_CONFIG_DIR

function scratch(): string {
  const d = mkdtempSync(join(tmpdir(), 'waw-rebind-'))
  made.push(d)
  return d
}

afterEach(() => {
  clearSessionWorkspaces()
  if (prevCfg === undefined) delete process.env.TUI_CONFIG_DIR
  else process.env.TUI_CONFIG_DIR = prevCfg
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function saved(
  cfgDir: string,
  id: string,
  workspaceRoot: string,
  workspaceKind?: 'local' | 'remote',
): Promise<void> {
  const file: SessionFile = {
    meta: {
      id,
      title: id,
      createdAt: 1,
      updatedAt: 2,
      workspaceRoot,
      ...(workspaceKind ? { workspaceKind } : {}),
    },
    messages: [{ role: 'user', content: `hello from ${id}` }],
    blocks: [{ kind: 'user', text: `hello from ${id}` }],
  }
  await saveSession(cfgDir, file)
}

describe('opening a session adopts its recorded directory', () => {
  it('binds the local directory when it exists here', async () => {
    const cfg = scratch()
    const project = scratch()
    process.env.TUI_CONFIG_DIR = cfg
    await saved(cfg, 'rebind-1', project)

    const feed = kernelFeed()
    const opened = await feed.session?.('rebind-1')
    feed.cancel()

    expect(opened).not.toBeNull()
    expect(getSessionWorkspace('rebind-1')).toEqual({
      kind: 'local',
      root: canonicalRoot(project),
    })
  })

  it('leaves the session unbound when the recorded directory is not here', async () => {
    const cfg = scratch()
    process.env.TUI_CONFIG_DIR = cfg
    const gone = join(scratch(), 'does-not-exist')
    await saved(cfg, 'rebind-2', gone)

    const feed = kernelFeed()
    const opened = await feed.session?.('rebind-2')
    feed.cancel()

    expect(opened).not.toBeNull()
    // No binding means the next run falls back to the process root — better
    // than pointing every tool at a path that does not exist.
    expect(getSessionWorkspace('rebind-2')).toBeNull()
  })

  it('does not rebind a header that says its root is REMOTE', async () => {
    // Two Linux machines share path spellings, so "the directory exists here"
    // is not evidence the session is local. The header now says which kind it
    // is; a remote one is left for the host's persisted binding.
    const cfg = scratch()
    const project = scratch()
    process.env.TUI_CONFIG_DIR = cfg
    await saved(cfg, 'rebind-remote', project, 'remote')

    const feed = kernelFeed()
    const opened = await feed.session?.('rebind-remote')
    feed.cancel()

    expect(opened).not.toBeNull()
    expect(getSessionWorkspace('rebind-remote')).toBeNull()
  })

  it('does not overwrite a binding the session already has', async () => {
    const cfg = scratch()
    const recorded = scratch()
    const chosen = scratch()
    process.env.TUI_CONFIG_DIR = cfg
    await saved(cfg, 'rebind-3', recorded)

    setSessionWorkspace('rebind-3', localWorkspace(chosen))

    const feed = kernelFeed()
    await feed.session?.('rebind-3')
    feed.cancel()

    // An explicit workspace::switch during the session wins over the header.
    expect(getSessionWorkspace('rebind-3')).toEqual({ kind: 'local', root: chosen })
  })
})
