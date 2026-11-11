import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppConfig } from '../../config/index.js'
import { createComposition } from '../composition.js'
import { clearSessionWorkspaces, setSessionWorkspace } from '../session-workspace.js'
import { remoteToolRouting, type RemotePrimitives } from './routing.js'

function cfg(): AppConfig {
  return {
    stub: true,
    workspaceRoot: process.cwd(),
    configDir: mkdtempSync(join(tmpdir(), 'waw-remote-composition-')),
    skillsDir: mkdtempSync(join(tmpdir(), 'waw-remote-skills-')),
    llm: {
      apiKey: undefined,
      baseUrl: undefined,
      model: 'gpt-4o-mini',
      wireFormat: 'openai_chat',
      temperature: 0.7,
      reasoningEffort: 'off',
      contextTokens: 128_000,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
    toolBlacklist: [],
    tasks: { foregroundMs: 120_000, maxMs: 1_800_000 },
    plugins: { storePath: '/tmp/plugins.json', autoLoad: [], servers: [], disabledPlugins: [] },
  }
}

function primitives(): RemotePrimitives {
  return {
    async exec() {
      return { stdout: '', stderr: '', exitCode: 0 }
    },
    async readFile() {
      return ''
    },
    async writeFile(path) {
      return { path }
    },
    async stat(path) {
      return { path, size: 0, isDir: false, mode: '-rw-r--r--', modTime: '2026-01-01T00:00:00Z' }
    },
    async listDir(path) {
      return { path, entries: [] }
    },
    async startJob() {
      return { jobId: 'job-1', pid: 1 }
    },
    async jobOutput() {
      return {
        stdout: '',
        stderr: '',
        outNext: 0,
        errNext: 0,
        state: 'done' as const,
        exitCode: 0,
      }
    },
    async jobKill() {},
  }
}

function advertised(
  composition: ReturnType<typeof createComposition>,
  sessionId?: string,
): string[] {
  return composition.toolsFor(sessionId).map((tool) => tool.function.name)
}

afterEach(() => {
  remoteToolRouting.install(null)
  clearSessionWorkspaces()
})

describe('remote advertise filter', () => {
  it('hides the workspace tools a remote binding cannot serve, and only in that binding', () => {
    const composition = createComposition(cfg(), { mode: 'desktop' })
    setSessionWorkspace('s-remote', { kind: 'remote', sshHost: 'h', root: '/data/ws' })
    remoteToolRouting.install({ bind: () => primitives() })

    const remote = advertised(composition, 's-remote')
    // Adapter-backed: offered, and the router sends it to the remote host.
    expect(remote).toContain('fs::read_file')
    expect(remote).toContain('cmd::apply_patch')
    // A workspace tool with no adapter (OCR runs through a local model) is not
    // offered: it would only ever refuse, costing a turn.
    expect(remote).not.toContain('workspace::read_image')

    // A local conversation keeps the full surface…
    expect(advertised(composition, 's-local')).toContain('workspace::read_image')
    // …and the registry itself is untouched, so `/tools` still lists it.
    expect(composition.toolsOpenAi().map((t) => t.function.name)).toContain('workspace::read_image')
  })

  it('exposes the router through the remote module, which is how the SSH transport installs', () => {
    const composition = createComposition(cfg(), { mode: 'desktop' })
    const api = composition.modules.get<{ routing?: unknown }>('remote')
    // The desktop bridge plugin throws at load time when this seam is missing,
    // so the module handle is part of the contract, not an implementation detail.
    expect(api?.routing).toBe(remoteToolRouting)
  })

  it('hides every workspace tool while no transport is installed, and leaves host tools alone', () => {
    const composition = createComposition(cfg(), { mode: 'desktop' })
    setSessionWorkspace('s-remote', { kind: 'remote', sshHost: 'h', root: '/data/ws' })

    const remote = advertised(composition, 's-remote')
    expect(remote).not.toContain('fs::read_file')
    expect(remote).not.toContain('shell::exec')
    // Composed handlers (shell policy, background tasks) need the transport too.
    expect(remote).not.toContain('cmd::task')
    // Host tools do not depend on the remote machine.
    expect(remote).toContain('misc::echo')
    // Still registered: the refusal comes from the router, not from absence.
    expect(composition.registry.get('fs::read_file')).toBeDefined()
  })
})
