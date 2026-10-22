// 知识图谱记忆存储：内置版 @modelcontextprotocol/server-memory 的本地实现。
// 数据落盘 JSONL（memory.jsonl），兼容 MCP server-memory 的存储格式（type=entity/relation）。
// 无子进程：agent-service 进程内直接读写，9 个 mem::* 内置工具共用此 store。
import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { Injectable } from '@nestjs/common'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('knowledge-graph.store', 'db', 'basic')

export interface KnowledgeEntity {
  name: string
  entityType: string
  observations: string[]
}

export interface KnowledgeRelation {
  from: string
  to: string
  relationType: string
}

export interface KnowledgeGraph {
  entities: KnowledgeEntity[]
  relations: KnowledgeRelation[]
}

export interface AddObservationsResult {
  entityName: string
  addedObservations: string[]
}

/** 默认数据文件：agent-service/data/memory.jsonl（启动目录相对）。 */
function defaultMemoryPath(): string {
  const env = process.env.MEMORY_FILE_PATH?.trim()
  if (env) {
    return isAbsolute(env) ? env : join(process.cwd(), env)
  }
  const dataRoot = process.env.WAW_DATA_ROOT?.trim() || 'data'
  return join(process.cwd(), dataRoot, 'memory.jsonl')
}

@Injectable()
export class KnowledgeGraphStore {
  private readonly memoryFilePath: string

  constructor(memoryFilePath?: string) {
    this.memoryFilePath = memoryFilePath ?? defaultMemoryPath()
  }

  get filePath(): string {
    return this.memoryFilePath
  }

  private async loadGraph(): Promise<KnowledgeGraph> {
    try {
      const data = await fs.readFile(this.memoryFilePath, 'utf-8')
      const graph: KnowledgeGraph = { entities: [], relations: [] }
      for (const line of data.split('\n')) {
        const item = line.trim()
        if (!item) continue
        try {
          const parsed = JSON.parse(item) as {
            type?: string
            name?: string
            entityType?: string
            observations?: string[]
            from?: string
            to?: string
            relationType?: string
          }
          if (parsed.type === 'entity') {
            graph.entities.push({
              name: String(parsed.name ?? ''),
              entityType: String(parsed.entityType ?? ''),
              observations: Array.isArray(parsed.observations)
                ? parsed.observations.map(String)
                : [],
            })
          } else if (parsed.type === 'relation') {
            graph.relations.push({
              from: String(parsed.from ?? ''),
              to: String(parsed.to ?? ''),
              relationType: String(parsed.relationType ?? ''),
            })
          }
        } catch {
          // 跳过损坏行，不阻塞整体读取
        }
      }
      return graph
    } catch (err) {
      if (
        err instanceof Error &&
        'code' in err &&
        (err as NodeJS.ErrnoException).code === 'ENOENT'
      ) {
        return { entities: [], relations: [] }
      }
      throw err
    }
  }

  private async saveGraph(graph: KnowledgeGraph): Promise<void> {
    const lines = [
      ...graph.entities.map((e) =>
        JSON.stringify({
          type: 'entity',
          name: e.name,
          entityType: e.entityType,
          observations: e.observations,
        }),
      ),
      ...graph.relations.map((r) =>
        JSON.stringify({
          type: 'relation',
          from: r.from,
          to: r.to,
          relationType: r.relationType,
        }),
      ),
    ]
    const dir = dirname(this.memoryFilePath)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(this.memoryFilePath, lines.join('\n'), 'utf-8')
    log.debug(
      { entities: graph.entities.length, relations: graph.relations.length, event: 'kg.saved' },
      'knowledge graph saved',
    )
  }

  /** 旧格式迁移：memory.json（单 JSON 对象）→ memory.jsonl。仅在默认路径不存在时执行。 */
  async ensureLegacyMigration(): Promise<void> {
    const legacy = join(dirname(this.memoryFilePath), 'memory.json')
    try {
      await fs.access(legacy)
    } catch {
      return // 无旧文件
    }
    try {
      await fs.access(this.memoryFilePath)
      return // 新文件已存在，不迁移
    } catch {
      // 继续迁移
    }
    try {
      const raw = await fs.readFile(legacy, 'utf-8')
      const parsed = JSON.parse(raw) as KnowledgeGraph
      if (parsed && Array.isArray(parsed.entities)) {
        await this.saveGraph(parsed)
        log.debug({ event: 'kg.legacy_migrated' }, 'legacy memory migrated')
      }
    } catch {
      // 旧文件损坏则忽略
    }
  }

  async readGraph(): Promise<KnowledgeGraph> {
    return this.loadGraph()
  }

  async createEntities(entities: KnowledgeEntity[]): Promise<KnowledgeEntity[]> {
    const graph = await this.loadGraph()
    const newEntities = entities.filter(
      (e) => !graph.entities.some((existing) => existing.name === e.name),
    )
    graph.entities.push(...newEntities)
    await this.saveGraph(graph)
    return newEntities
  }

  async createRelations(relations: KnowledgeRelation[]): Promise<KnowledgeRelation[]> {
    const graph = await this.loadGraph()
    const newRelations = relations.filter(
      (r) =>
        !graph.relations.some(
          (existing) =>
            existing.from === r.from &&
            existing.to === r.to &&
            existing.relationType === r.relationType,
        ),
    )
    graph.relations.push(...newRelations)
    await this.saveGraph(graph)
    return newRelations
  }

  async addObservations(
    observations: Array<{ entityName: string; contents: string[] }>,
  ): Promise<AddObservationsResult[]> {
    const graph = await this.loadGraph()
    const results: AddObservationsResult[] = []
    for (const o of observations) {
      const entity = graph.entities.find((e) => e.name === o.entityName)
      if (!entity) {
        throw new Error(`Entity with name ${o.entityName} not found`)
      }
      const added = o.contents.filter((c) => !entity.observations.includes(c))
      entity.observations.push(...added)
      results.push({ entityName: o.entityName, addedObservations: added })
    }
    await this.saveGraph(graph)
    return results
  }

  async deleteEntities(entityNames: string[]): Promise<void> {
    const graph = await this.loadGraph()
    graph.entities = graph.entities.filter((e) => !entityNames.includes(e.name))
    graph.relations = graph.relations.filter(
      (r) => !entityNames.includes(r.from) && !entityNames.includes(r.to),
    )
    await this.saveGraph(graph)
  }

  async deleteObservations(
    deletions: Array<{ entityName: string; observations: string[] }>,
  ): Promise<void> {
    const graph = await this.loadGraph()
    for (const d of deletions) {
      const entity = graph.entities.find((e) => e.name === d.entityName)
      if (entity) {
        entity.observations = entity.observations.filter((o) => !d.observations.includes(o))
      }
    }
    await this.saveGraph(graph)
  }

  async deleteRelations(relations: KnowledgeRelation[]): Promise<void> {
    const graph = await this.loadGraph()
    graph.relations = graph.relations.filter(
      (r) =>
        !relations.some(
          (del) => r.from === del.from && r.to === del.to && r.relationType === del.relationType,
        ),
    )
    await this.saveGraph(graph)
  }

  /** 子串包含检索（对齐 server-memory search_nodes 语义，大小写不敏感）。 */
  async searchNodes(query: string): Promise<KnowledgeGraph> {
    const graph = await this.loadGraph()
    const q = query.toLowerCase()
    const filteredEntities = graph.entities.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.entityType.toLowerCase().includes(q) ||
        e.observations.some((o) => o.toLowerCase().includes(q)),
    )
    const names = new Set(filteredEntities.map((e) => e.name))
    const filteredRelations = graph.relations.filter((r) => names.has(r.from) || names.has(r.to))
    return { entities: filteredEntities, relations: filteredRelations }
  }

  async openNodes(names: string[]): Promise<KnowledgeGraph> {
    const graph = await this.loadGraph()
    const filteredEntities = graph.entities.filter((e) => names.includes(e.name))
    const nameSet = new Set(filteredEntities.map((e) => e.name))
    const filteredRelations = graph.relations.filter(
      (r) => nameSet.has(r.from) || nameSet.has(r.to),
    )
    return { entities: filteredEntities, relations: filteredRelations }
  }
}
