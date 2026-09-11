/** The `/tools` inventory data — tools, mcp plugins, and skills, with a readiness state. */

export type ToolKind = 'tool' | 'mcp' | 'skill'

/** One-glance readiness of a slot (matches the tools-board pills). */
export type ToolState = 'loaded' | 'idle' | 'running' | 'done' | 'error'

export interface ToolEntry {
  kind: ToolKind
  name: string
  desc: string
  state: ToolState
}

export const toolIndex: ToolEntry[] = [
  // mcp plugins
  { kind: 'mcp', name: 'mcp-context7', desc: 'library docs', state: 'loaded' },
  { kind: 'mcp', name: 'mcp-browser', desc: 'drive a real browser', state: 'loaded' },
  { kind: 'mcp', name: 'mcp-code', desc: 'workspace code index', state: 'idle' },
  { kind: 'mcp', name: 'mcp-llm', desc: 'model catalog', state: 'error' },
  // built-in tools
  { kind: 'tool', name: 'shell::exec', desc: 'run a pwsh command', state: 'done' },
  { kind: 'tool', name: 'shell::ls', desc: 'list a directory', state: 'loaded' },
  { kind: 'tool', name: 'fs::read', desc: 'read a file', state: 'loaded' },
  { kind: 'tool', name: 'fs::write', desc: 'write a file', state: 'loaded' },
  { kind: 'tool', name: 'web::search', desc: 'search the web', state: 'running' },
  { kind: 'tool', name: 'http::fetch', desc: 'fetch a URL', state: 'loaded' },
  { kind: 'tool', name: 'memory', desc: 'persistent session memory', state: 'idle' },
  { kind: 'tool', name: 'plan', desc: 'multi-step plan', state: 'loaded' },
  { kind: 'tool', name: 'goal', desc: 'track a goal', state: 'loaded' },
  { kind: 'tool', name: 'ask_human', desc: 'HITL approval', state: 'loaded' },
  { kind: 'tool', name: 'subagent', desc: 'spawn a sub-agent', state: 'idle' },
  // skills
  { kind: 'skill', name: 'skill::frontend-design', desc: 'UI design discipline', state: 'loaded' },
  { kind: 'skill', name: 'skill::brainstorming', desc: 'design conversations', state: 'loaded' },
  { kind: 'skill', name: 'skill::writing-plans', desc: 'implementation plans', state: 'idle' },
]

/** Filter the inventory by name or description (substring). */
export function filterTools(query: string): ToolEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return toolIndex
  return toolIndex.filter(
    (t) => t.name.toLowerCase().includes(q) || t.desc.toLowerCase().includes(q),
  )
}
