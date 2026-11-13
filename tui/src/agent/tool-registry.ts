// agent/tool-registry.ts — tool registration center. Registers + looks up tools, no execution.
import type { RegisteredTool, ToolDefinition, ToolHandler, OpenAiTool } from './types.js'
import { toolDescription } from './tool-guidance.js'
import { withCallDescription } from './tool-note.js'

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>()

  register(definition: ToolDefinition, handler: ToolHandler): void {
    if (this.tools.has(definition.name)) {
      throw new Error(`tool already registered: ${definition.name}`)
    }
    this.tools.set(definition.name, { definition, handler })
  }

  /** Desktop mode: allow same-name replace when consolidating overlapping tools. */
  upsert(definition: ToolDefinition, handler: ToolHandler): void {
    if (this.tools.has(definition.name)) {
      // eslint-disable-next-line no-console
      console.warn(`[tools] replace registered tool: ${definition.name}`)
    }
    this.tools.set(definition.name, { definition, handler })
  }

  unregister(name: string): boolean {
    return this.tools.delete(name)
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name)
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()].map((t) => t.definition)
  }

  toOpenAiTools(): OpenAiTool[] {
    return this.list().map((d) => ({
      type: 'function',
      function: {
        name: d.name,
        description: toolDescription(d),
        parameters: withCallDescription(d.inputSchema),
      },
    }))
  }
}
