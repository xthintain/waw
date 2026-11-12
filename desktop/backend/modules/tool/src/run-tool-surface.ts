// 单次 Agent run 的工具广告面：内置始终完整 schema；扩展工具需 advertise 后才进 tools[]。
import type { ToolDefinition } from '@desktop/shared-types'
import { BUILTIN_PLUGIN_ID } from '@desktop/shared/tools/builtin-ids'
import { withActionDescription } from '@desktop/shared/tools/tool-action-description'
import { toolDescription } from '@desktop/shared/tools/tool-guidance'
import type { OpenAiTool, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { isReadImageToolName } from '@desktop/session/tools/session-tool-disables'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('run-tool-surface', 'tool', 'basic')

export const DEFAULT_TOOL_CATALOG_LIMIT = 40

export interface ToolUsageLookup {
  getUseCount(pluginId: string): number
  listCachedBriefs?(): ToolBrief[]
}

export interface ToolBrief {
  name: string
  brief: string
  pluginId?: string
  pluginName?: string
}

/** 是否属于内置广告面（不进 search/load/目录机制）。 */
export function isBuiltinToolDef(d: ToolDefinition): boolean {
  return d.source === 'builtin' || d.pluginId === BUILTIN_PLUGIN_ID
}

export function definitionToOpenAiTool(d: ToolDefinition): OpenAiTool {
  return {
    type: 'function',
    function: {
      name: d.name,
      description: toolDescription(d),
      parameters: withActionDescription(d.inputSchema),
    },
  }
}

function briefText(description?: string): string {
  const t = (description ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return '（无说明）'
  return t.length <= 48 ? t : `${t.slice(0, 48)}…`
}

/**
 * 本轮对模型可见的 tools[]：起步仅内置；load_tools 后追加扩展工具完整 schema。
 */
export class RunToolSurface {
  private readonly advertised = new Set<string>()
  private readonly disabled = new Set<string>()

  constructor(
    private readonly registry: ToolRegistry,
    private readonly usage?: ToolUsageLookup,
  ) {}

  /** 将已注册的非内置工具加入本轮广告面。返回成功加入的名称。 */
  advertise(names: string[]): string[] {
    const added: string[] = []
    for (const raw of names) {
      const name = raw.trim()
      if (!name) continue
      const tool = this.registry.get(name)
      if (!tool) continue
      if (isBuiltinToolDef(tool.definition)) continue
      if (this.advertised.has(name)) {
        added.push(name)
        continue
      }
      this.advertised.add(name)
      log.debug({ event: 'tool_surface.advertise', name })
      added.push(name)
    }
    return added
  }

  isAdvertised(name: string): boolean {
    const tool = this.registry.get(name)
    if (!tool) return false
    if (this.disabled.has(name) && !isReadImageToolName(name)) return false
    if (isBuiltinToolDef(tool.definition)) return true
    return this.advertised.has(name)
  }

  isDisabled(name: string): boolean {
    return this.disabled.has(name)
  }

  disable(name: string): void {
    this.disabled.add(name)
  }

  enable(names: string[]): string[] {
    const out: string[] = []
    for (const n of names) {
      if (this.disabled.delete(n)) out.push(n)
    }
    return out
  }

  enableAll(): string[] {
    const out = [...this.disabled]
    this.disabled.clear()
    return out
  }

  statusSnapshot(): {
    disabled: string[]
    advertised: string[]
    builtins: string[]
  } {
    const builtins = this.registry
      .list()
      .filter((d) => d.source === 'builtin')
      .map((d) => d.name)
    return {
      disabled: [...this.disabled].sort(),
      advertised: [...this.advertised].sort(),
      builtins,
    }
  }

  toOpenAiTools(): OpenAiTool[] {
    const out: OpenAiTool[] = []
    for (const d of this.registry.list()) {
      if (this.disabled.has(d.name) && !isReadImageToolName(d.name)) continue
      if (isBuiltinToolDef(d) || this.advertised.has(d.name)) {
        out.push(definitionToOpenAiTool(d))
      }
    }
    return out
  }

  /** 非内置工具 brief 目录（按插件 useCount 降序）。 */
  briefCatalog(limit = DEFAULT_TOOL_CATALOG_LIMIT): ToolBrief[] {
    const max = Math.max(0, Math.floor(limit))
    const fromReg = this.registry
      .list()
      .filter((d) => !isBuiltinToolDef(d))
      .map((d) => ({
        name: d.name,
        brief: briefText(d.description),
        pluginId: d.pluginId,
        pluginName: d.pluginName,
        useCount: d.pluginId ? (this.usage?.getUseCount(d.pluginId) ?? 0) : 0,
      }))
    const seen = new Set(fromReg.map((x) => x.name))
    const fromCache = (this.usage?.listCachedBriefs?.() ?? [])
      .filter((b) => !seen.has(b.name))
      .map((b) => ({
        ...b,
        useCount: b.pluginId ? (this.usage?.getUseCount(b.pluginId) ?? 0) : 0,
      }))
    const items = [...fromReg, ...fromCache]
      .sort((a, b) => {
        if (b.useCount !== a.useCount) return b.useCount - a.useCount
        return a.name.localeCompare(b.name)
      })
      .slice(0, max)

    return items.map(({ name, brief, pluginId, pluginName }) => ({
      name,
      brief,
      pluginId,
      pluginName,
    }))
  }

  searchBriefs(q: string, limit = 20): ToolBrief[] {
    const needle = q.trim().toLowerCase()
    if (!needle) return []
    const max = Math.min(Math.max(1, Math.floor(limit)), 50)
    const merged = new Map<string, ToolBrief>()
    for (const d of this.registry.list().filter((x) => !isBuiltinToolDef(x))) {
      merged.set(d.name, {
        name: d.name,
        brief: briefText(d.description),
        pluginId: d.pluginId,
        pluginName: d.pluginName,
      })
    }
    for (const b of this.usage?.listCachedBriefs?.() ?? []) {
      if (!merged.has(b.name)) merged.set(b.name, b)
    }
    return [...merged.values()]
      .filter((d) => {
        const hay = [d.name, d.brief, d.pluginName, d.pluginId]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return hay.includes(needle)
      })
      .slice(0, max)
  }

  formatCatalogForPrompt(limit = DEFAULT_TOOL_CATALOG_LIMIT): string {
    const items = this.briefCatalog(limit)
    const lines = [
      '',
      '## 扩展工具目录（名称摘要）',
      '- 下列工具**不是**内置工具；内置工具已在 tools 列表中可直接调用。',
      '- 需要调用扩展工具时：先用 `tool::search` 搜索简要信息，再用 `tool::load` 加载详细用法到本轮上下文，然后才能 function-call。',
      '- `tool::load` 才会启动对应外部进程；闲置约 15 分钟后进程会退出，再次 load/调用会重新拉起。',
      '- 本目录最多列出约 40 个常用名称；更多请 `tool::search`。',
    ]
    if (items.length === 0) {
      lines.push('- （当前无已发现的扩展工具；安装后需 tool::load 才会拉起进程）')
      return lines.join('\n')
    }
    lines.push('')
    for (const it of items) {
      const plugin = it.pluginName ? ` [${it.pluginName}]` : ''
      lines.push(`- \`${it.name}\`${plugin} — ${it.brief}`)
    }
    return lines.join('\n')
  }

  /** 供 load_tools 返回的详细信息（不含 builtin）。 */
  detailFor(name: string): {
    name: string
    description?: string
    /** 工具自带的使用规范；load_tools 的结果就是模型刚发现它时唯一的手册。 */
    usage?: string
    pluginId?: string
    pluginName?: string
    inputSchema: ToolDefinition['inputSchema']
    advertised: boolean
  } | null {
    const tool = this.registry.get(name)
    if (!tool || isBuiltinToolDef(tool.definition)) return null
    const d = tool.definition
    return {
      name: d.name,
      description: d.description,
      ...(d.usage ? { usage: d.usage } : {}),
      pluginId: d.pluginId,
      pluginName: d.pluginName,
      inputSchema: d.inputSchema,
      advertised: this.advertised.has(d.name),
    }
  }
}
