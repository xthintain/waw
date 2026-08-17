import { describe, expect, it } from 'vitest'
import { registerBuiltinTools, ToolRegistry } from '../src/business/tools'
import { RunToolSurface } from '../src/business/tools/run-tool-surface'
import { BUILTIN_TOOLS_USAGE_SECTION } from '../src/agents/builtin-tools-prompt'
import { buildAgentSystemPrompt } from '../src/agents/build-agent-system-prompt'
import { AGENT_SYSTEM_PROMPT } from '../src/agents/agent-system-prompt'

describe('buildAgentSystemPrompt', () => {
  it('包含基础规范、内置工具规范与扩展目录各一段', () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const surface = new RunToolSurface(registry)
    const prompt = buildAgentSystemPrompt({ registry, toolSurface: surface })

    expect(prompt.startsWith(AGENT_SYSTEM_PROMPT.trim())).toBe(true)
    expect(prompt).toContain(BUILTIN_TOOLS_USAGE_SECTION)
    expect(prompt).toContain('## 内置工具名目录')
    expect(prompt).toContain('## Tool calling（必须遵守）')
    expect(prompt).toContain('<invoke')
    expect(prompt).toContain('`shell_exec`')
    expect(prompt).toContain('`search_conversation_context`')
    expect(prompt).toContain('`plan_create`')
    expect(prompt).toContain('Plan 模式')
    expect(prompt).toContain('## 扩展工具目录')
    expect(prompt.split('## 内置工具（每轮 system 注入）').length).toBe(2)
  })

  it('contextCompressed 仅追加一行提醒，不重复完整内置章节', () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const surface = new RunToolSurface(registry)
    const plain = buildAgentSystemPrompt({ registry, toolSurface: surface })
    const compressed = buildAgentSystemPrompt({
      registry,
      toolSurface: surface,
      contextCompressed: true,
    })

    expect(compressed).toContain('## 上下文已压缩')
    expect(compressed.length).toBeGreaterThan(plain.length)
    expect(compressed.split(BUILTIN_TOOLS_USAGE_SECTION).length).toBe(2)
  })
})
