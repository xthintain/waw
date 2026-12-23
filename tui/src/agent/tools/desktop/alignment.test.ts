import { mkdtemp, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../../../config/index.js'
import { PRESENT_RULE, REPORT_RULE } from '../../system-prompt.js'
import { createComposition } from '../../composition.js'
import { clearSessionWorkspaces, setSessionWorkspace } from '../../session-workspace.js'
import { WawTools, resolveWawToolsBinary } from '../../../host/native-tools/waw-tools.js'
import type { CallToolResult, ToolContext, ToolDefinition } from '../../types.js'

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined

beforeAll(() => {
  if (binary) nativeTools = new WawTools(binary)
})

afterAll(async () => {
  await nativeTools?.close()
})

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

afterEach(() => {
  clearSessionWorkspaces()
})

function json(res: CallToolResult): Record<string, unknown> {
  return JSON.parse(text(res)) as Record<string, unknown>
}

async function setup(): Promise<{
  dir: string
  cfgDir: string
  c: ReturnType<typeof createComposition>
  ctx: ToolContext
  def: (name: string) => ToolDefinition
}> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-desktop-align-'))
  const cfgDir = join(dir, '.waw')
  await mkdir(cfgDir, { recursive: true })
  const base = loadConfig()
  const cfg = { ...base, workspaceRoot: dir, configDir: cfgDir }
  const c = createComposition(cfg, { mode: 'desktop', ...(nativeTools ? { nativeTools } : {}) })
  // These tests exercise HANDLERS, not the disclosure policy: admit every
  // registered name so an on-demand pack can be called directly, exactly as it
  // would be after tool::load.
  c.surface.advertise(c.registry.list().map((t) => t.name))
  return {
    dir,
    cfgDir,
    c,
    ctx: { requestId: 'test', signal: new AbortController().signal, workspaceRoot: dir },
    def: (name: string) => {
      const found = c.registry.get(name)
      if (!found) throw new Error(`missing tool: ${name}`)
      return found.definition
    },
  }
}

describe('desktop tool contracts match web-agent', () => {
  it.skipIf(!binary)('misc::calc uses a/op/b, not an expression string', async () => {
    const { c, ctx, def } = await setup()
    expect(def('misc::calc').inputSchema).toMatchObject({
      required: ['a', 'op', 'b'],
      properties: {
        a: { type: 'number' },
        op: { type: 'string', enum: ['add', 'sub', 'mul', 'div'] },
        b: { type: 'number' },
      },
    })
    expect(text(await c.executor.call('misc::calc', { a: 2, op: 'mul', b: 3 }, ctx))).toBe('6')
    expect(text(await c.executor.call('misc::calc', { a: 1, op: 'div', b: 0 }, ctx))).toBe(
      'division by zero',
    )
  })

  it.skipIf(!binary)(
    'misc::echo returns the text unchanged and misc::now returns an ISO string',
    async () => {
      const { c, ctx, def } = await setup()
      expect(text(await c.executor.call('misc::echo', { text: 'hi' }, ctx))).toBe('hi')
      expect(def('misc::now').inputSchema).toEqual({ type: 'object', properties: {} })
      expect(text(await c.executor.call('misc::now', {}, ctx))).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      )
    },
  )

  it('misc::ask_human requires `prompt`, not `question`', async () => {
    const { def } = await setup()
    expect(def('misc::ask_human').inputSchema).toMatchObject({
      required: ['prompt'],
      properties: { prompt: { type: 'string' } },
    })
    expect(def('misc::ask_human').inputSchema.properties).not.toHaveProperty('question')
  })

  it('web::fetch exposes the web schema (url only) and web::search accepts language', async () => {
    const { def } = await setup()
    expect(def('web::fetch').inputSchema).toMatchObject({
      required: ['url'],
      properties: { url: { type: 'string' } },
    })
    expect(def('web::fetch').inputSchema.properties).not.toHaveProperty('maxBytes')
    expect(def('web::search').inputSchema.properties).toHaveProperty('language')
  })

  it('code::map uses the web action enum and code::syntax lists the shared languages', async () => {
    const { def } = await setup()
    expect(def('code::map').inputSchema.properties).toMatchObject({
      action: { enum: ['structure', 'deps', 'importers', 'diff'] },
    })
    expect(def('code::syntax').inputSchema.properties).toMatchObject({
      language: {
        enum: ['rust', 'go', 'python', 'ts', 'js', 'java', 'cpp', 'c', 'csharp', 'lua'],
      },
    })
  })

  it('memory tools expose full item schemas', async () => {
    const { def } = await setup()
    for (const name of [
      'mem::create_entities',
      'mem::create_relations',
      'mem::add_observations',
      'mem::delete_entities',
      'mem::delete_observations',
      'mem::delete_relations',
      'mem::search_nodes',
      'mem::open_nodes',
    ]) {
      expect(def(name).inputSchema.required?.length, name).toBeGreaterThan(0)
      expect(Object.keys(def(name).inputSchema.properties ?? {}).length, name).toBeGreaterThan(0)
    }
  })

  it.skipIf(!binary)('fs tools use the web schemas and output envelopes', async () => {
    const { c, ctx, dir, def } = await setup()
    expect(def('fs::write_file').inputSchema.properties).toHaveProperty('mkdir')
    expect(def('fs::stat_path').inputSchema).toMatchObject({
      required: ['path'],
      properties: { path: { type: 'string' } },
    })

    const written = json(
      await c.executor.call(
        'fs::write_file',
        { path: 'a/b.txt', content: 'hello\n', mkdir: false },
        ctx,
      ),
    )
    // mkdir:false must be honoured — the parent does not exist yet.
    expect(written.error).toBeTruthy()

    const ok = json(
      await c.executor.call('fs::write_file', { path: 'a/b.txt', content: 'hello\n' }, ctx),
    )
    expect(ok).toMatchObject({ path: join(dir, 'a', 'b.txt'), bytes: 6 })

    expect(json(await c.executor.call('fs::read_file', { path: 'a/b.txt' }, ctx))).toEqual({
      path: join(dir, 'a', 'b.txt'),
      content: 'hello\n',
    })

    const st = json(await c.executor.call('fs::stat_path', { path: 'a/b.txt' }, ctx))
    expect(st).toMatchObject({ size: 6, isDir: false })
    expect(typeof st.mode).toBe('string')
    expect(typeof st.modTime).toBe('string')
    expect(st).not.toHaveProperty('mtimeMs')

    // A string "false" must NOT be treated as recursive.
    const notRecursive = await c.executor.call(
      'fs::remove',
      { path: 'a', recursive: 'false' as unknown as boolean },
      ctx,
    )
    expect(notRecursive.isError).toBe(true)
    expect(await readFile(join(dir, 'a/b.txt'), 'utf8')).toBe('hello\n')

    expect(json(await c.executor.call('fs::mkdir', { path: 'c' }, ctx))).toEqual({
      path: join(dir, 'c'),
    })
    expect(json(await c.executor.call('fs::move', { from: 'c', to: 'd' }, ctx))).toEqual({
      from: join(dir, 'c'),
      to: join(dir, 'd'),
    })
    expect(json(await c.executor.call('fs::remove', { path: 'd', recursive: true }, ctx))).toEqual({
      path: join(dir, 'd'),
    })
  })

  it.skipIf(!binary)('cmd::apply_patch takes patch only and applies Codex patches', async () => {
    const { c, ctx, dir, def } = await setup()
    expect(def('cmd::apply_patch').inputSchema).toMatchObject({
      required: ['patch'],
      properties: { patch: { type: 'string' } },
    })
    expect(def('cmd::apply_patch').inputSchema.properties).not.toHaveProperty('content')

    const patch = [
      '*** Begin Patch',
      '*** Add File: note.txt',
      '+created by patch',
      '*** End Patch',
    ].join('\n')
    const res = await c.executor.call('cmd::apply_patch', { patch }, ctx)
    expect(res.isError).not.toBe(true)
    expect(await readFile(join(dir, 'note.txt'), 'utf8')).toBe('created by patch\n')
  })

  it.skipIf(!binary)(
    'memory store applies the web semantics (dedupe, relations, missing entity)',
    async () => {
      const { c, ctx, cfgDir } = await setup()
      const created = JSON.parse(
        text(
          await c.executor.call(
            'mem::create_entities',
            { entities: [{ name: 'A', entityType: 't', observations: ['x'] }] },
            ctx,
          ),
        ),
      ) as unknown[]
      expect(created).toHaveLength(1)

      const again = JSON.parse(
        text(
          await c.executor.call(
            'mem::create_entities',
            { entities: [{ name: 'A', entityType: 't', observations: ['x'] }] },
            ctx,
          ),
        ),
      ) as unknown[]
      expect(again).toHaveLength(0)

      const rel = JSON.parse(
        text(
          await c.executor.call(
            'mem::create_relations',
            { relations: [{ from: 'A', to: 'A', relationType: 'self' }] },
            ctx,
          ),
        ),
      ) as unknown[]
      expect(rel).toHaveLength(1)
      // A second identical call is deduplicated against the stored graph.
      const relAgain = JSON.parse(
        text(
          await c.executor.call(
            'mem::create_relations',
            { relations: [{ from: 'A', to: 'A', relationType: 'self' }] },
            ctx,
          ),
        ),
      ) as unknown[]
      expect(relAgain).toHaveLength(0)

      const missing = await c.executor.call(
        'mem::add_observations',
        { observations: [{ entityName: 'Z', contents: ['y'] }] },
        ctx,
      )
      expect(missing.isError).toBe(true)

      const search = json(await c.executor.call('mem::search_nodes', { query: 'a' }, ctx))
      expect(search.entities).toHaveLength(1)
      expect(search.relations).toHaveLength(1)

      // JSONL on disk, aligned with web.
      expect(await readFile(join(cfgDir, 'memory.jsonl'), 'utf8')).toContain('"type":"entity"')
    },
  )

  it.skipIf(!binary)('plan and workflow tools expose the web schemas', async () => {
    const { c, ctx, def } = await setup()
    expect(def('cmd::plan::create').inputSchema).toMatchObject({
      required: ['objective'],
      properties: { kind: { enum: ['project', 'feature', 'problem'] } },
    })
    expect(def('cmd::plan::update_todo').inputSchema).toMatchObject({
      required: ['todoId'],
      properties: { status: { enum: ['pending', 'in_progress', 'completed', 'skipped'] } },
    })
    expect(def('cmd::goal::update').inputSchema).toMatchObject({
      required: ['status'],
      properties: { status: { enum: ['awaiting_confirm', 'complete'] } },
    })

    const plan = json(
      await c.executor.call('cmd::plan::create', { objective: '修一个 bug' }, ctx),
    ) as { plan: { kind: string; currentTodo: { status: string } } }
    expect(plan.plan.kind).toBe('problem')
    expect(plan.plan.currentTodo.status).toBe('in_progress')

    const got = json(await c.executor.call('cmd::plan::get', {}, ctx)) as {
      plan: { mustCompleteProgress: string }
    }
    expect(got.plan.mustCompleteProgress).toBe('0/6')

    const link = json(
      await c.executor.call('workflow::build_link', { src_node_id: '1', slot: 0 }, ctx),
    )
    expect(link.link).toEqual(['1', 0])

    const saved = json(
      await c.executor.call(
        'workflow::save_template',
        { name: 't', prompt: { 1: { class_type: 'Agent', inputs: {} } } },
        ctx,
      ),
    ) as { id: string }
    expect(saved.id).toBeTruthy()
    const listed = JSON.parse(
      text(await c.executor.call('workflow::list_templates', {}, ctx)),
    ) as Array<{ id: string }>
    expect(listed.map((t) => t.id)).toContain(saved.id)
  })

  it('shell::register creates a callable template tool, and disable/enable drive the surface', async () => {
    const { c, ctx, def } = await setup()
    expect(def('shell::register').inputSchema).toMatchObject({
      required: ['name', 'description', 'commandTemplate'],
    })
    const reg = await c.executor.call(
      'shell::register',
      { name: 'greet', description: 'greet', commandTemplate: 'echo {{who}}' },
      ctx,
    )
    expect(reg.isError).not.toBe(true)
    const out = text(await c.executor.call('greet', { who: 'waw' }, ctx))
    expect(out).toContain('waw')

    // The runtime tool must be admitted to the run's advertise list.
    const advertised: string[] = []
    const disabled = new Set<string>()
    const surface = {
      advertise: (names: string[]) => {
        advertised.push(...names)
        return names
      },
      disable: (n: string) => disabled.add(n),
      enable: (names: string[]) => {
        for (const n of names) disabled.delete(n)
        return names
      },
      enableAll: () => {
        const out2 = [...disabled]
        disabled.clear()
        return out2
      },
      statusSnapshot: () => ({
        disabled: [...disabled],
        advertised: [...advertised],
        builtins: c.registry.list().map((t) => t.name),
        externa: [],
      }),
    }
    await c.executor.call(
      'shell::register',
      { name: 'greet2', description: 'greet', commandTemplate: 'echo {{who}}' },
      { ...ctx, toolSurface: surface },
    )
    expect(advertised).toContain('greet2')
    await c.executor.call('shell::disable', { names: ['greet2'] }, { ...ctx, toolSurface: surface })
    expect(disabled.has('greet2')).toBe(true)
    await c.executor.call('shell::enable', { names: ['greet2'] }, { ...ctx, toolSurface: surface })
    expect(disabled.has('greet2')).toBe(false)

    expect(def('shell::set_proxy').inputSchema.properties).toHaveProperty('noProxy')
    expect(def('shell::list').inputSchema).toEqual({ type: 'object', properties: {} })
  })

  it.skipIf(!binary)('plan and goal state are scoped to the run session', async () => {
    const { c, ctx } = await setup()
    await c.executor.call(
      'cmd::plan::create',
      { objective: 'feature work' },
      { ...ctx, sessionId: 's1' },
    )
    const other = json(await c.executor.call('cmd::plan::get', {}, { ...ctx, sessionId: 's2' }))
    expect(other.plan).toBeNull()
    const mine = json(await c.executor.call('cmd::plan::get', {}, { ...ctx, sessionId: 's1' })) as {
      plan: { kind: string }
    }
    expect(mine.plan.kind).toBe('feature')

    // Clearing ends plan mode: get returns null and updates are refused.
    await c.executor.call('cmd::plan::clear', {}, { ...ctx, sessionId: 's1' })
    expect(
      json(await c.executor.call('cmd::plan::get', {}, { ...ctx, sessionId: 's1' })).plan,
    ).toBeNull()
    const afterClear = await c.executor.call(
      'cmd::plan::update_todo',
      { todoId: 't1', status: 'completed' },
      { ...ctx, sessionId: 's1' },
    )
    expect(afterClear.isError).toBe(true)
  })

  it.skipIf(!binary)(
    'workspace::switch requires confirmation and redirects fs tools after approval',
    async () => {
      const { c, ctx, dir } = await setup()
      await mkdir(join(dir, 'next'), { recursive: true })
      const canonical = await realpath(join(dir, 'next'))
      const asked = await c.executor.call('workspace::switch', { path: 'next' }, ctx)
      expect(asked.isError).toBeFalsy()
      const payload = json(asked)
      expect(payload).toMatchObject({
        __waw_tool_confirm_required__: true,
        tool: 'workspace::switch',
      })
      expect(String(payload.prompt)).toContain(canonical)
      // Not switched yet: a write still lands in the previous root.
      await c.executor.call('fs::write_file', { path: 'before.txt', content: 'old' }, ctx)
      await expect(readFile(join(dir, 'before.txt'), 'utf8')).resolves.toBe('old')

      const approved = { ...ctx, confirmApproved: true }
      expect(
        json(await c.executor.call('workspace::switch', { path: 'next' }, approved)),
      ).toMatchObject({ ok: true, workspaceRoot: canonical })
      expect(
        json(await c.executor.call('fs::write_file', { path: 'x.txt', content: 'x' }, ctx)),
      ).toMatchObject({ path: join(canonical, 'x.txt') })
      // The old root must not receive the file.
      await expect(readFile(join(dir, 'x.txt'), 'utf8')).rejects.toThrow()
    },
  )

  it.skipIf(!binary)(
    'workspace::switch rejects home and filesystem root even when approved',
    async () => {
      const { c, ctx, dir } = await setup()
      const approved = { ...ctx, confirmApproved: true }
      const home = await c.executor.call('workspace::switch', { path: homedir() }, approved)
      expect(home.isError).toBe(true)
      expect(text(home)).toContain('refusing to switch workspace')
      const root = await c.executor.call('workspace::switch', { path: parse(dir).root }, approved)
      expect(root.isError).toBe(true)
      expect(text(root)).toContain('filesystem root')
      // The workspace root must not have moved.
      const written = json(
        await c.executor.call('fs::write_file', { path: 'stays.txt', content: 'ok' }, ctx),
      )
      expect(written).toMatchObject({ path: join(dir, 'stays.txt') })
    },
  )

  it.skipIf(!binary)('workspace::switch moves only the conversation that asked', async () => {
    const { c, ctx, dir } = await setup()
    await mkdir(join(dir, 'next'), { recursive: true })
    const canonical = await realpath(join(dir, 'next'))
    const a = { ...ctx, sessionId: 'conv-a', confirmApproved: true }
    const b = { ...ctx, sessionId: 'conv-b' }
    try {
      const switched = json(await c.executor.call('workspace::switch', { path: 'next' }, a))
      expect(switched).toMatchObject({ ok: true, workspaceRoot: canonical })

      // Both conversations write the same relative name; only A is redirected.
      await c.executor.call('fs::write_file', { path: 'x.txt', content: 'a' }, a)
      await c.executor.call('fs::write_file', { path: 'x.txt', content: 'b' }, b)
      expect(await readFile(join(canonical, 'x.txt'), 'utf8')).toBe('a')
      expect(await readFile(join(dir, 'x.txt'), 'utf8')).toBe('b')
    } finally {
      clearSessionWorkspaces()
    }
  })

  it.skipIf(!binary)(
    'a locally bound conversation runs its fs tools in that directory',
    async () => {
      const { c, ctx, dir } = await setup()
      await mkdir(join(dir, 'project'), { recursive: true })
      const bound = { ...ctx, sessionId: 'local-conv' }
      setSessionWorkspace('local-conv', { kind: 'local', root: join(dir, 'project') })
      try {
        const written = json(
          await c.executor.call('fs::write_file', { path: 'note.txt', content: 'hi' }, bound),
        )
        expect(written).toMatchObject({ path: join(dir, 'project', 'note.txt') })
        // The process-default root must not receive it.
        await expect(readFile(join(dir, 'note.txt'), 'utf8')).rejects.toThrow()
      } finally {
        clearSessionWorkspaces()
      }
    },
  )

  it('workspace::switch refuses a remotely bound conversation instead of lying', async () => {
    const { c, ctx, dir } = await setup()
    await mkdir(join(dir, 'next'), { recursive: true })
    const remoteCtx = { ...ctx, sessionId: 'remote-session', confirmApproved: true }
    setSessionWorkspace(remoteCtx.sessionId, { kind: 'remote', sshHost: 'host', root: '/srv/app' })
    try {
      const res = await c.executor.call('workspace::switch', { path: 'next' }, remoteCtx)
      expect(res.isError).toBe(true)
      expect(text(res)).toContain('ssh://host/srv/app')
    } finally {
      clearSessionWorkspaces()
    }
  })

  it.skipIf(!binary)(
    'fs::remove refuses the workspace root even with a trailing separator',
    async () => {
      const { c, ctx, dir } = await setup()
      const res = await c.executor.call('fs::remove', { path: `${dir}/`, recursive: true }, ctx)
      expect(res.isError).toBe(true)
      expect(text(res)).toContain('cannot remove workspace root')
    },
  )

  // Only Windows resolves `d:/workspace/waw` and `D:\workspace\waw` to the same
  // directory; on POSIX the differently-cased path is a distinct nonexistent one.
  it.skipIf(process.platform !== 'win32' || !binary)(
    'fs::remove refuses the workspace root when the drive letter case differs',
    async () => {
      const { c, ctx, dir } = await setup()
      // `resolvePathAgainstRoots` returns `resolve()` of the caller's spelling, so
      // the lower-case drive survives; a raw `===` against the root missed it.
      const lowerDrive = dir.charAt(0).toLowerCase() + dir.slice(1)
      const res = await c.executor.call(
        'fs::remove',
        { path: `${lowerDrive}/`, recursive: true },
        ctx,
      )
      expect(res.isError).toBe(true)
      expect(text(res)).toContain('cannot remove workspace root')
      // And the directory is still there.
      expect((await stat(dir)).isDirectory()).toBe(true)
    },
  )

  it('shell::disable refuses protected meta tools', async () => {
    const { c, ctx } = await setup()
    const res = json(
      await c.executor.call('shell::disable', { names: ['shell::enable', 'misc::echo'] }, ctx),
    ) as { disabled: string[]; skipped: Array<{ name: string; reason: string }> }
    expect(res.disabled).toContain('misc::echo')
    expect(res.skipped.some((s) => s.name === 'shell::enable')).toBe(true)
  })

  it('every tool the progress/visual rules name is registered', async () => {
    // A rule that names a tool the surface does not have teaches the model to
    // call something that will fail; this is the cheapest place to catch it.
    const { c } = await setup()
    const registered = new Set(c.registry.list().map((tool) => tool.name))
    const named = `${REPORT_RULE} ${PRESENT_RULE}`.match(/[a-z]+::[a-z_]+/g) ?? []
    expect(named.length).toBeGreaterThan(0)
    const missing = [...new Set(named)].filter((name) => !registered.has(name))
    expect(missing).toEqual([])
  })

  it('stub tools keep the web contract even when desktop cannot run them', async () => {
    const { def } = await setup()
    expect(def('workflow::run').inputSchema.properties).toHaveProperty('templateId')
    expect(def('workflow::fill_run').inputSchema.required).toEqual(['fills'])
    expect(def('sandbox::e2b').inputSchema).toMatchObject({ required: ['action'] })
    expect(def('sandbox::envd').inputSchema).toMatchObject({
      required: ['action'],
      properties: { action: { enum: ['status', 'start', 'stop', 'restart', 'logs'] } },
    })
    expect(def('bdy::cp').inputSchema.required).toEqual(['from', 'to'])
    expect(def('bdy::search').inputSchema.required).toEqual(['key'])
    expect(def('cmd::scheduler').inputSchema.properties).toHaveProperty('delayMs')
    expect(def('cmd::subagent').inputSchema.properties).toHaveProperty('tasks')
    expect(def('ui::present').inputSchema.required).toEqual(['items'])
    expect(def('browser_use').inputSchema.required).toEqual(['script'])
    expect(def('misc::remote_agent_daemon').inputSchema.required).toEqual(['agentId', 'action'])
  })
})
