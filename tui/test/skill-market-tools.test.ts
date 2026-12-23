/**
 * The model-facing plugins over a fake hub: routing, listing and removal.
 *
 * The hub itself is covered elsewhere (plugin-hub.test.ts, plugin-file-transport)
 * and the network by skill-install.test.ts; here the question is what the TOOLS
 * hand the model — which branch an install takes, what a listing says, and that
 * removing a book takes its directory with it.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import type { DesktopToolPorts } from '../src/agent/desktop-ports/types.js'
import type { ToolContext } from '../src/agent/types.js'
import { registerDesktopPluginTools } from '../src/agent/tools/desktop/plugin.js'
import { registerDesktopSkillTools } from '../src/agent/tools/desktop/skill.js'
import { applyNativeToolRuntime } from '../src/agent/tools/desktop/native-runtime.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import type { PluginServer, ServerStatus } from '../src/plugin-hub/types.js'
import { buildZip } from './helpers/zip-fixture.js'

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined

beforeAll(() => {
  if (binary) nativeTools = new WawTools(binary)
})

afterAll(async () => {
  await nativeTools?.close()
})

const SKILL_MD = '---\nname: pdf\ndescription: Work with PDFs\n---\n\n# PDF\n'

interface FakeHub {
  servers: PluginServer[]
  statuses: Map<string, ServerStatus>
  live: Set<string>
}

function makeHub(initial: PluginServer[] = []) {
  const h: FakeHub = { servers: [], statuses: new Map(), live: new Set() }
  const statusOf = (s: PluginServer): ServerStatus => ({
    id: s.id,
    name: s.name,
    state:
      s.transport === 'file'
        ? h.statuses.get(s.id)?.enabled === false
          ? 'idle'
          : 'active'
        : h.live.has(s.id)
          ? 'active'
          : 'idle',
    transport: s.transport,
    toolCount: 0,
    pids: [],
    enabled: h.statuses.get(s.id)?.enabled ?? true,
    origin: s.origin,
    ...(s.skill ? { skill: s.skill } : {}),
  })
  const put = (s: PluginServer): void => {
    const i = h.servers.findIndex((x) => x.id === s.id)
    if (i >= 0) h.servers[i] = s
    else h.servers.push(s)
    h.statuses.set(s.id, statusOf(s))
  }
  const api = {
    listServers: () => [...h.servers],
    status: () => [...h.statuses.values()],
    addServer: put,
    removeServer: (id: string) => {
      const i = h.servers.findIndex((s) => s.id === id)
      if (i < 0) return { ok: false, reason: `unknown plugin: ${id}` }
      h.servers.splice(i, 1)
      h.statuses.delete(id)
      return { ok: true }
    },
    reload: async (id: string) => {
      if (!h.servers.some((s) => s.id === id)) throw new Error(`unknown plugin: ${id}`)
      h.live.add(id)
      const s = h.servers.find((x) => x.id === id)!
      h.statuses.set(id, statusOf(s))
      return { ok: true as const }
    },
    setEnabled: (id: string, on: boolean) => {
      const st = h.statuses.get(id)
      if (!st) return
      h.statuses.set(id, { ...st, enabled: on, state: on ? st.state : 'idle' })
    },
    search: () => [],
  }
  for (const s of initial) put(s)
  return { api, h }
}

let skillsDir: string
let registry: ToolRegistry
let hub: ReturnType<typeof makeHub>

beforeEach(() => {
  skillsDir = mkdtempSync(join(tmpdir(), 'waw-skill-tools-'))
  hub = makeHub()
  registry = new ToolRegistry()
  const ports = {
    config: { skillsDir },
    plugins: hub.api,
  } as unknown as DesktopToolPorts
  registerDesktopPluginTools(registry, ports)
  registerDesktopSkillTools(registry, ports)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function run(
  name: string,
  args: Record<string, unknown>,
  opts: { confirmApproved?: boolean } = { confirmApproved: true },
) {
  const tool = registry.get(name)
  if (!tool) throw new Error(`tool not registered: ${name}`)
  const ctx: ToolContext = {
    requestId: 'test',
    signal: new AbortController().signal,
    workspaceRoot: skillsDir,
    ...(opts.confirmApproved ? { confirmApproved: true } : {}),
  }
  const result = await tool.handler(args, ctx)
  const text = result.content.map((c) => c.text).join('')
  return { result, text, json: result.isError ? undefined : (JSON.parse(text) as unknown) }
}

function zipOf(entries: Array<{ path: string; content: string }>): Response {
  return new Response(buildZip(entries), { headers: { 'content-type': 'application/zip' } })
}

describe('plugin::install routing', () => {
  it('keeps the npm branch: an npx stdio server that comes up', async () => {
    const { json } = await run('plugin::install', { ref: 'browser-use-mcp' })
    expect(json).toMatchObject({
      ok: true,
      id: 'browser-use-mcp',
      status: 'active',
      packageRef: 'browser-use-mcp',
    })
    expect(hub.h.servers[0]).toMatchObject({ transport: 'stdio', command: 'npx' })
  })

  it('installs a GitHub book when the ref names a repository', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => zipOf([{ path: 'pdf-main/SKILL.md', content: SKILL_MD }])),
    )
    const { json } = await run('plugin::install', { ref: 'acme/pdf' })
    expect(json).toMatchObject({ ok: true, id: 'pdf', kind: 'skill', source: 'github' })
    expect(hub.h.servers[0]).toMatchObject({ transport: 'file', origin: 'skill' })
    expect(readFileSync(join(skillsDir, 'pdf', 'SKILL.md'), 'utf8')).toContain('# PDF')
  })

  it('honours an explicit source over the ref shape', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) =>
        String(input).includes('/api/v1/download')
          ? zipOf([{ path: 'SKILL.md', content: SKILL_MD }])
          : new Response(JSON.stringify({ results: [] }), { status: 200 }),
      ),
    )
    // `awspace/pdf` looks like GitHub; source=clawhub must still mean ClawHub.
    const { json } = await run('plugin::install', {
      ref: 'awspace/pdf',
      source: 'clawhub',
    })
    expect(json).toMatchObject({ ok: true, source: 'clawhub', ref: 'awspace/pdf' })
  })

  it('reports an install failure as an error result, not a throw', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => zipOf([{ path: 'mcp-main/README.md', content: 'no book' }])),
    )
    const { result, text } = await run('plugin::install', { ref: 'acme/mcp' })
    expect(result.isError).toBe(true)
    expect(text).toContain('plugin::install ref=<package>')
  })

  it('requires confirmation before installing an npm plugin or a skill book', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)

    const npm = await run('plugin::install', { ref: 'browser-use-mcp', version: '1.2.3' }, {})
    expect(npm.json).toMatchObject({
      __waw_tool_confirm_required__: true,
      tool: 'plugin::install',
    })
    expect(npm.text).toContain('browser-use-mcp@1.2.3')
    expect(npm.text).toContain('npx')
    expect(hub.h.servers).toEqual([])
    expect(hub.h.live.size).toBe(0)

    const skill = await run('plugin::install', { ref: 'acme/pdf' }, {})
    expect(skill.json).toMatchObject({
      __waw_tool_confirm_required__: true,
      tool: 'plugin::install',
    })
    const skillPrompt = String((skill.json as { prompt?: string }).prompt)
    expect(skillPrompt).toContain('acme/pdf')
    expect(skillPrompt).toContain(skillsDir)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(hub.h.servers).toEqual([])
  })
})

describe('plugin::search market sources', () => {
  it('stays local by default and never touches the network', async () => {
    const spy = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', spy)
    const { json } = await run('plugin::search', { q: 'pdf' })
    expect(spy).not.toHaveBeenCalled()
    expect(json).toMatchObject({ query: 'pdf' })
  })

  it('merges GitHub market hits when source=github', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              items: [
                {
                  full_name: 'acme/pdf-skills',
                  html_url: 'https://github.com/acme/pdf-skills',
                  description: 'books',
                  stargazers_count: 42,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    )
    const { json } = await run('plugin::search', { q: 'pdf', source: 'github' })
    const hits = (json as { hits: Array<Record<string, unknown>> }).hits
    expect(hits).toContainEqual(
      expect.objectContaining({
        source: 'github',
        kind: 'skill',
        id: 'acme/pdf-skills',
        stars: 42,
      }),
    )
  })

  it('requires confirmation before loading an existing or npm plugin', async () => {
    hub.h.servers.push({
      id: 'existing',
      name: 'existing',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      origin: 'import',
    })
    const byId = await run('plugin::search', { q: 'existing', loadId: 'existing' }, {})
    expect(byId.json).toMatchObject({
      __waw_tool_confirm_required__: true,
      tool: 'plugin::search',
    })
    expect(byId.text).toContain('node')
    expect(byId.text).toContain('server.js')
    expect(hub.h.live.size).toBe(0)

    const byRef = await run('plugin::search', { q: 'pkg', loadRef: 'browser-use-mcp' }, {})
    expect(byRef.json).toMatchObject({
      __waw_tool_confirm_required__: true,
      tool: 'plugin::search',
    })
    expect(byRef.text).toContain('npx')
    expect(byRef.text).toContain('browser-use-mcp')
    expect(hub.h.servers.map((s) => s.id)).toEqual(['existing'])
    expect(hub.h.live.size).toBe(0)

    const approved = await run('plugin::search', { q: 'pkg', loadRef: 'browser-use-mcp' })
    expect((approved.json as { loaded: { id: string } }).loaded.id).toBe('browser-use-mcp')
    expect(hub.h.live.has('browser-use-mcp')).toBe(true)
  })
})

describe('plugin::list / plugin::uninstall / skill::read', () => {
  function installBook(): void {
    hub.h.servers.push({
      id: 'pdf',
      name: 'pdf',
      transport: 'file',
      origin: 'skill',
      skill: {
        source: 'github',
        ref: 'acme/pdf',
        description: 'Work with PDFs',
        files: ['SKILL.md'],
      },
    })
    const skill = hub.h.servers[0]!.skill
    hub.h.statuses.set('pdf', {
      id: 'pdf',
      name: 'pdf',
      state: 'active',
      transport: 'file',
      toolCount: 0,
      pids: [],
      enabled: true,
      origin: 'skill',
      ...(skill ? { skill } : {}),
    })
    const target = join(skillsDir, 'pdf')
    // The book's files, written the way installSkill lays them out.
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'SKILL.md'), SKILL_MD)
  }

  it('marks a book as kind skill with its install path', async () => {
    installBook()
    const { json } = await run('plugin::list', {})
    expect(json).toContainEqual(
      expect.objectContaining({
        id: 'pdf',
        kind: 'skill',
        source: 'github',
        ref: 'acme/pdf',
        files: 1,
        installPath: join(skillsDir, 'pdf'),
      }),
    )
  })

  it('removes the directory along with the declaration', async () => {
    installBook()
    const { json } = await run('plugin::uninstall', { id: 'pdf' })
    expect(json).toMatchObject({ ok: true, removed: 'pdf', directoryRemoved: true })
    expect(existsSync(join(skillsDir, 'pdf'))).toBe(false)
    expect(hub.h.servers).toEqual([])
  })

  function wrapSkillNative(): void {
    applyNativeToolRuntime(
      registry,
      nativeTools,
      () => skillsDir,
      (name, args) => {
        if (name !== 'skill::read') return undefined
        const id = String(args.id ?? '').trim()
        const statuses = hub.api.status()
        const servers = hub.api.listServers()
        const server = servers.find((s) => s.id === id)
        const status = statuses.find((s) => s.id === id)
        const available = servers
          .filter((s) => s.transport === 'file')
          .filter((s) => {
            const st = statuses.find((x) => x.id === s.id)
            return !st || st.enabled !== false
          })
          .map((s) => s.id)
        return {
          skillsDir,
          available,
          skill:
            server && server.transport === 'file'
              ? {
                  id: server.id,
                  name: server.name,
                  files: server.skill?.files ?? [],
                  enabled: status ? status.enabled !== false : true,
                }
              : null,
        }
      },
    )
  }

  it.skipIf(!binary)('reads SKILL.md for the model', async () => {
    installBook()
    wrapSkillNative()
    const { json } = await run('skill::read', { id: 'pdf' })
    expect(json).toMatchObject({ id: 'pdf', name: 'pdf', file: 'SKILL.md', truncated: false })
    expect((json as { content: string }).content).toContain('# PDF')
  })

  it.skipIf(!binary)('refuses a disabled book and an unknown id', async () => {
    installBook()
    wrapSkillNative()
    hub.api.setEnabled('pdf', false)
    const disabled = await run('skill::read', { id: 'pdf' })
    expect(disabled.result.isError).toBe(true)
    expect(disabled.text).toContain('disabled')
    const unknown = await run('skill::read', { id: 'ghost' })
    expect(unknown.result.isError).toBe(true)
    expect(unknown.text).toContain('unknown skill')
  })

  it('returns a Rust-only error when skill::read is called without native runtime', async () => {
    installBook()
    const unwrapped = await run('skill::read', { id: 'pdf' })
    expect(unwrapped.result.isError).toBe(true)
    expect(unwrapped.text).toContain('waw-tools')
  })
})

describe('plugin::import confirmation and validation', () => {
  const config = JSON.stringify({
    mcpServers: {
      demo: { command: 'node', args: ['server.js'], env: { TOKEN: 'x' } },
    },
  })

  it('shows the imported command and asks before registering it', async () => {
    const asked = await run('plugin::import', { content: config }, {})
    expect(asked.json).toMatchObject({
      __waw_tool_confirm_required__: true,
      tool: 'plugin::import',
    })
    expect(asked.text).toContain('demo')
    expect(asked.text).toContain('node')
    expect(asked.text).toContain('server.js')
    expect(hub.h.servers).toEqual([])

    const approved = await run('plugin::import', { content: config })
    expect(approved.json).toMatchObject({ ok: true, imported: ['demo'] })
    expect(hub.h.servers[0]).toMatchObject({ id: 'demo', command: 'node', args: ['server.js'] })
  })

  it('skips stdio servers with missing or control-character commands', async () => {
    const bad = JSON.stringify({
      mcpServers: {
        missing: { args: [] },
        newline: { command: 'node\ncalc.exe', args: [] },
        ctrlArg: { command: 'node', args: ['a\u0000b'] },
        good: { command: 'node', args: ['ok.js'] },
      },
    })
    const asked = await run('plugin::import', { content: bad }, {})
    expect(asked.text).toContain('good')
    expect(asked.text).not.toContain('calc.exe')
    expect(asked.text).not.toContain('missing')
    expect(asked.text).not.toContain('ctrlArg')

    const approved = await run('plugin::import', { content: bad })
    const json = approved.json as {
      imported: string[]
      skipped: Array<{ id: string; reason: string }>
    }
    expect(json.imported).toEqual(['good'])
    expect(json.skipped.map((s) => s.id)).toEqual(['missing', 'newline', 'ctrlArg'])
    expect(json.skipped.find((s) => s.id === 'newline')?.reason).toContain('control characters')
    expect(hub.h.servers.map((s) => s.id)).toEqual(['good'])
  })
})
