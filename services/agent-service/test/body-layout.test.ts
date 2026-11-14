/**
 * 正文版式契约：system 里必须有规则，完整规格由 ui::layout_spec 按需取。
 *
 * 规则与规格分开是刻意的——规格（元素 → 字号/行高/用法）体积大，只在写长回答
 * 时有用；常驻 system 会让每轮都付这份 token。
 */
import { describe, expect, it } from 'vitest'
import { AGENT_SYSTEM_PROMPT } from '../src/business/prompts/agent-system-prompt'
import {
  BODY_LAYOUT_GUIDE,
  BODY_LAYOUT_RULES,
  BODY_LAYOUT_SPEC,
} from '../src/business/prompts/body-layout'
import {
  LAYOUT_SPEC_TOOL,
  layoutSpecHandler,
  layoutSpecTool,
} from '../src/business/tools/builtin/layout-spec.tool'

describe('body layout contract', () => {
  it('is injected into the agent system prompt', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain(BODY_LAYOUT_RULES)
  })

  it('requires the parts the layout depends on', () => {
    for (const rule of [
      '结论先行',
      '证据',
      '风险',
      '标题最多三级',
      '段间空一行',
      '表格',
      'mermaid',
      '来源',
    ]) {
      expect(BODY_LAYOUT_RULES).toContain(rule)
    }
  })

  it('replaced the legacy prose rules instead of stacking new ones', () => {
    // The old prompt carried a paragraph-rhythm rule, a fixed chapter order and
    // a written-out list example; the actionable rewrite must not leave them
    // behind as a second, conflicting set.
    expect(BODY_LAYOUT_RULES).not.toContain('一段一意')
    expect(BODY_LAYOUT_RULES).not.toContain('章节顺序固定')
    expect(BODY_LAYOUT_RULES).not.toContain('导语')
    expect(AGENT_SYSTEM_PROMPT).not.toContain('我具备以下能力')
  })

  // The layout is for the closing note only. A model that starts reporting
  // findings between tool calls is not "following the layout early" — it is
  // breaking the dialogue contract, and both rules have to say so.
  it('scopes the layout to the final summary', () => {
    expect(BODY_LAYOUT_RULES).toContain('只作用于最终总结')
    expect(AGENT_SYSTEM_PROMPT).toContain('只含 tool call、不含正文')
    expect(AGENT_SYSTEM_PROMPT).toContain('刚发现的根因')
  })

  it('keeps the spec out of the always-on prompt', () => {
    expect(AGENT_SYSTEM_PROMPT).not.toContain('## 版式规格')
    expect(BODY_LAYOUT_SPEC).toContain('H2 标题')
    expect(BODY_LAYOUT_SPEC).toContain('Mermaid 图')
  })

  it('exposes the whole contract through the tool', async () => {
    expect(layoutSpecTool.name).toBe(LAYOUT_SPEC_TOOL)
    expect(layoutSpecTool.source).toBe('builtin')
    const result = await layoutSpecHandler({}, { requestId: 'test' } as never)
    const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    expect(text).toBe(BODY_LAYOUT_GUIDE)
    expect(text).toContain('正文版式')
    expect(text).toContain('版式规格')
  })
})
