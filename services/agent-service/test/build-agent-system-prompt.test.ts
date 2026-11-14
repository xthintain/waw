import { describe, expect, it } from 'vitest'
import { registerBuiltinTools, ToolRegistry } from '../src/business/tools'
import { RunToolSurface } from '../src/business/tools/surface/run-tool-surface'
import { BUILTIN_TOOLS_USAGE_SECTION } from '../src/business/prompts/builtin-tools-prompt'
import { buildAgentSystemPrompt } from '../src/business/prompts/build-agent-system-prompt'
import {
  AGENT_SYSTEM_PROMPT,
  STAGE_METHOD_RULES,
} from '../src/business/prompts/agent-system-prompt'

describe('buildAgentSystemPrompt', () => {
  it('包含基础规范、内置工具规范与扩展目录各一段', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const surface = new RunToolSurface(registry)
    const prompt = await buildAgentSystemPrompt({ registry, toolSurface: surface })

    expect(prompt.startsWith(AGENT_SYSTEM_PROMPT.trim())).toBe(true)
    expect(prompt).toContain(BUILTIN_TOOLS_USAGE_SECTION)
    expect(prompt).toContain('## 内置工具名目录')
    expect(prompt).toContain('## Tool calling（必须遵守）')
    expect(prompt).toContain('<invoke')
    expect(prompt).toContain('`shell::exec`')
    expect(prompt).toContain('`session::search_context`')
    expect(prompt).toContain('`cmd::plan::create`')
    expect(prompt).toContain('Plan 模式')
    // Turn completion is the wire's own `finish` item; the prompt must not ask
    // the model for a self-reported marker.
    expect(prompt).not.toContain('本轮结束契约')
    expect(prompt).not.toContain('"$waw"')
    expect(prompt).toContain('## 扩展工具目录')
    expect(prompt.split('## 内置工具（每轮 system 注入）').length).toBe(2)
  })

  it('方法段在静态 base prompt 里，技能书索引随目录注入', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const surface = new RunToolSurface(registry)
    const prompt = await buildAgentSystemPrompt({ registry, toolSurface: surface })

    // base 里就有，因此工作流绑定模板 / 子 agent / 远端走同一份 base 时都不会丢。
    expect(AGENT_SYSTEM_PROMPT).toContain(STAGE_METHOD_RULES)
    expect(prompt).toContain('## 方法与阶段（必须遵守）')
    // Planning is a judgement here too: the old unconditional "plan first for
    // any goal or edit" contradicts the TUI rule and must be gone.
    expect(AGENT_SYSTEM_PROMPT).toContain('问答、查询或一步改动直接做')
    expect(AGENT_SYSTEM_PROMPT).not.toContain('任何目标或修改，先')
    expect(prompt).toContain('`skill::read { id }`')
    expect(prompt).toContain('## 技能书（skill::read）')
    expect(prompt).toContain('`waw-stage-locate`')
  })

  it('agentsMdReminder 非空时注入项目约定段', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const surface = new RunToolSurface(registry)
    const plain = await buildAgentSystemPrompt({ registry, toolSurface: surface })
    const withRule = await buildAgentSystemPrompt({
      registry,
      toolSurface: surface,
      agentsMdReminder: '<system-reminder>MY GLOBAL RULE</system-reminder>',
    })
    expect(plain).not.toContain('MY GLOBAL RULE')
    expect(withRule).toContain('## 项目约定（AGENTS.md / CLAUDE.md）')
    expect(withRule).toContain('MY GLOBAL RULE')
  })

  it('base prompt 要求把用户强调与经验写入 memory', async () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('## 记忆（mem::*，必须使用）')
    expect(AGENT_SYSTEM_PROMPT).toContain('`mem::add_observations`')
    expect(AGENT_SYSTEM_PROMPT).toContain('用户明确强调')
    expect(AGENT_SYSTEM_PROMPT).toContain('不要存密钥')
    // 项目约定：注入即遵守，子目录要自己查，冲突按作用域取舍。
    expect(AGENT_SYSTEM_PROMPT).toContain('## 项目约定（必须遵守）')
    expect(AGENT_SYSTEM_PROMPT).toContain('更深目录 > 项目根 > 全局')
    expect(AGENT_SYSTEM_PROMPT).toContain('`~/.claude/CLAUDE.md`')
  })

  it('contextCompressed 仅追加一行提醒，不重复完整内置章节', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const surface = new RunToolSurface(registry)
    const plain = await buildAgentSystemPrompt({ registry, toolSurface: surface })
    const compressed = await buildAgentSystemPrompt({
      registry,
      toolSurface: surface,
      contextCompressed: true,
    })

    expect(compressed).toContain('## 上下文已压缩')
    expect(compressed.length).toBeGreaterThan(plain.length)
    expect(compressed.split(BUILTIN_TOOLS_USAGE_SECTION).length).toBe(2)
  })

  it('注入 primaryRoot 时含执行工作区与勿 cd 提示', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const surface = new RunToolSurface(registry)
    const prompt = await buildAgentSystemPrompt({
      registry,
      toolSurface: surface,
      primaryRoot: '/home/u/proj',
      allowCustomCwd: false,
    })
    expect(prompt).toContain('## 执行工作区')
    expect(prompt).toContain('`/home/u/proj`')
    expect(prompt).toContain('禁止')
    expect(prompt).toContain('原样 shell')
    expect(prompt).toContain('cwd` 参数当前无效')
  })
})
