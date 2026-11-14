import { describe, expect, it } from 'vitest'
import { registerBuiltinTools, ToolRegistry } from '../src/business/tools'
import { RunToolSurface } from '../src/business/tools/surface/run-tool-surface'
import {
  MCP_TOOL_USAGE_RULES,
  buildPostCompactSystemReminder,
} from '../src/business/prompts/builtin-tools-prompt'

describe('buildPostCompactSystemReminder', () => {
  it('对齐 Grok：Available Skills + MCP 规则，包在 system-reminder 里', () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const surface = new RunToolSurface(registry)
    const text = buildPostCompactSystemReminder({ registry, toolSurface: surface })

    expect(text.startsWith('<system-reminder>')).toBe(true)
    expect(text.endsWith('</system-reminder>')).toBe(true)
    expect(text).toContain('## Available Skills')
    expect(text).toContain('## Connected MCP / Extension Tools')
    expect(text).toContain('## Tool calling（必须遵守）')
    expect(text).toContain('tool::search')
    expect(text).toContain('`shell::exec`')
    expect(text).toContain('<invoke')
    expect(text).toContain('不是 XML/skill 协议')
    // MCP 规则正文应在 reminder 中（章节标题可能改写）
    expect(MCP_TOOL_USAGE_RULES).toContain('tool::search')
    // 不把整段 BUILTIN_TOOLS_USAGE_SECTION 塞进 reminder（那是 system 的职责）
    expect(text).not.toContain('## 内置工具（每轮 system 注入）')
    expect(text.split('<system-reminder>').length).toBe(2)
  })
})
