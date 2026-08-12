// 工具目录 HTTP：只读列出已注册工具（builtin + mcp）。
import { Controller, Get, Inject } from '@nestjs/common'
import type { ToolDefinition } from '@waw/shared-types'
import { ToolRegistry } from '../business/tools/tool-registry'

@Controller('tools')
export class ToolsController {
  constructor(@Inject(ToolRegistry) private readonly registry: ToolRegistry) {}

  @Get()
  list(): ToolDefinition[] {
    return this.registry.list()
  }
}
