// 工具目录 HTTP：只读列出已注册工具（builtin + mcp）。
// GET /tools         → ToolDefinition[]（全量，含 category）
// GET /tools/catalog → ToolCatalogEntry[]（精简，供前端建字典，displayName 已裁剪 cmd::）
import { Controller, Get, Inject } from '@nestjs/common'
import type { ToolCatalogEntry, ToolDefinition } from '@desktop/shared-types'
import { ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('tools.controller', 'tool', 'basic')

/** canonical 名裁剪为 UI 展示名：`cmd::xxx` 去 `cmd::` 前缀；其余原样。 */
export function toDisplayName(name: string): string {
  return name.startsWith('cmd::') ? name.slice('cmd::'.length) : name
}

@Controller('tools')
export class ToolsController {
  constructor(@Inject(ToolRegistry) private readonly registry: ToolRegistry) {}

  @Get()
  list(): ToolDefinition[] {
    const tools = this.registry.list()
    log.debug({ count: tools.length, event: 'tools.list' }, 'list tools')
    return tools
  }

  @Get('catalog')
  catalog(): ToolCatalogEntry[] {
    const built = this.registry.list().map((d) => ({
      name: d.name,
      displayName: toDisplayName(d.name),
      category: d.category,
      description: d.description,
      source: d.source,
    }))
    log.debug({ count: built.length, event: 'tools.catalog' }, 'list tool catalog')
    return built
  }
}
