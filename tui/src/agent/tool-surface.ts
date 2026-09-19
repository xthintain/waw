// agent/tool-surface.ts — the advertise surface for one agent run. Built-ins always show
// their full schema; extension tools (Spec B) need advertise before entering tools[].
import type { ToolRegistry } from './tool-registry.js'
import type { OpenAiTool, ToolDefinition } from './types.js'

export class RunToolSurface {
  private readonly advertised = new Set<string>()
  private readonly disabled = new Set<string>()

  constructor(private readonly registry: ToolRegistry) {}

  advertise(names: string[]): string[] {
    const out: string[] = []
    for (const name of names) {
      if (!this.advertised.has(name)) {
        this.advertised.add(name)
        out.push(name)
      }
    }
    return out
  }

  isAdvertised(name: string): boolean {
    if (this.disabled.has(name)) return false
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

  statusSnapshot(): { disabled: string[]; advertised: string[]; builtins: string[] } {
    return {
      disabled: [...this.disabled].sort(),
      advertised: [...this.advertised].sort(),
      builtins: this.registry
        .list()
        .filter((d) => d.source !== 'plugin')
        .map((d) => d.name)
        .sort(),
    }
  }

  toOpenAiTools(): OpenAiTool[] {
    return this.registry
      .list()
      .filter((d) => {
        if (this.disabled.has(d.name)) return false
        return d.source !== 'plugin' || this.advertised.has(d.name)
      })
      .map((d) => ({
        type: 'function',
        function: { name: d.name, description: d.description, parameters: d.inputSchema },
      }))
  }

  detailFor(name: string): ToolDefinition | null {
    return this.registry.get(name)?.definition ?? null
  }

  searchBriefs(q: string, limit = 10): Array<{ name: string; description?: string }> {
    const needle = q.trim().toLowerCase()
    const all = this.registry.list()
    const filtered = needle
      ? all.filter(
          (d) =>
            d.name.toLowerCase().includes(needle) || d.description?.toLowerCase().includes(needle),
        )
      : all
    return filtered.slice(0, limit).map((d) => ({ name: d.name, description: d.description }))
  }
}
