import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolRegistry } from '../../tool-registry.js'
import { jsonResult, textResult } from '../_result.js'

type Entity = { name: string; entityType?: string; observations: string[] }
type Relation = { from: string; to: string; relationType: string }
type Graph = { entities: Entity[]; relations: Relation[] }

async function loadGraph(configDir: string): Promise<Graph> {
  const path = join(configDir, 'memory.json')
  try {
    const raw = await readFile(path, 'utf8')
    return JSON.parse(raw) as Graph
  } catch {
    return { entities: [], relations: [] }
  }
}

async function saveGraph(configDir: string, g: Graph): Promise<void> {
  await mkdir(configDir, { recursive: true })
  await writeFile(join(configDir, 'memory.json'), JSON.stringify(g, null, 2), 'utf8')
}

export function registerDesktopMemTools(registry: ToolRegistry, configDir: string): void {
  const mutate = (
    name: string,
    description: string,
    handler: (args: Record<string, unknown>, g: Graph) => void | Promise<void>,
  ) => {
    registry.upsert(
      {
        name,
        description,
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
        category: 'memory',
      },
      async (args) => {
        const g = await loadGraph(configDir)
        await handler(args, g)
        await saveGraph(configDir, g)
        return jsonResult({
          ok: true,
          entityCount: g.entities.length,
          relationCount: g.relations.length,
        })
      },
    )
  }

  const read = (
    name: string,
    description: string,
    handler: (args: Record<string, unknown>, g: Graph) => unknown | Promise<unknown>,
  ) => {
    registry.upsert(
      {
        name,
        description,
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
        category: 'memory',
      },
      async (args) => {
        const g = await loadGraph(configDir)
        const out = await handler(args, g)
        if (out && typeof out === 'object' && 'isError' in (out as object)) {
          return out as ReturnType<typeof textResult>
        }
        return jsonResult(out)
      },
    )
  }

  mutate('mem::create_entities', '创建记忆实体', async (args, g) => {
    const list = Array.isArray(args.entities) ? args.entities : []
    for (const e of list as Entity[]) {
      if (!e?.name) continue
      if (!g.entities.some((x) => x.name === e.name)) {
        g.entities.push({
          name: e.name,
          entityType: e.entityType,
          observations: e.observations ?? [],
        })
      }
    }
  })

  mutate('mem::create_relations', '创建记忆关系', async (args, g) => {
    const list = Array.isArray(args.relations) ? args.relations : []
    for (const r of list as Relation[]) {
      if (!r?.from || !r?.to) continue
      g.relations.push({
        from: r.from,
        to: r.to,
        relationType: r.relationType || 'related',
      })
    }
  })

  mutate('mem::add_observations', '追加实体观察', async (args, g) => {
    const list = Array.isArray(args.observations) ? args.observations : []
    for (const item of list as Array<{ entityName: string; contents: string[] }>) {
      const ent = g.entities.find((e) => e.name === item.entityName)
      if (!ent) continue
      ent.observations.push(...(item.contents ?? []))
    }
  })

  mutate('mem::delete_entities', '删除实体', async (args, g) => {
    const names = new Set((Array.isArray(args.entityNames) ? args.entityNames : []).map(String))
    g.entities = g.entities.filter((e) => !names.has(e.name))
    g.relations = g.relations.filter((r) => !names.has(r.from) && !names.has(r.to))
  })

  mutate('mem::delete_observations', '删除观察', async (args, g) => {
    const list = Array.isArray(args.deletions) ? args.deletions : []
    for (const d of list as Array<{ entityName: string; observations: string[] }>) {
      const ent = g.entities.find((e) => e.name === d.entityName)
      if (!ent) continue
      const drop = new Set(d.observations ?? [])
      ent.observations = ent.observations.filter((o) => !drop.has(o))
    }
  })

  mutate('mem::delete_relations', '删除关系', async (args, g) => {
    const list = Array.isArray(args.relations) ? args.relations : []
    g.relations = g.relations.filter(
      (r) =>
        !(list as Relation[]).some(
          (x) => x.from === r.from && x.to === r.to && x.relationType === r.relationType,
        ),
    )
  })

  read('mem::read_graph', '读取完整记忆图', async (_args, g) => g)

  read('mem::search_nodes', '搜索记忆节点', async (args, g) => {
    const q = String(args.query ?? '').toLowerCase()
    if (!q) return textResult('query required', true)
    const entities = g.entities.filter(
      (e) =>
        e.name.toLowerCase().includes(q) || e.observations.some((o) => o.toLowerCase().includes(q)),
    )
    return { entities, count: entities.length }
  })

  read('mem::open_nodes', '按名打开实体', async (args, g) => {
    const names = new Set((Array.isArray(args.names) ? args.names : []).map(String))
    return { entities: g.entities.filter((e) => names.has(e.name)) }
  })
}
