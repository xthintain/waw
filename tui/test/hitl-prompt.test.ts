// HitlPrompt 审批卡层次测试：来源行（ghostFaint）/ command（inverse）/ 命中规则行（ember）/
// 键位行 [E] deny+explain；无 matchedRule 不渲染 rule 行；无 command 品类无来源行；prompt 回归。
// 颜色照 hub-panel.test.ts 惯例在纯行函数层断言（美编不依赖 ANSI 编码）。
/* eslint-disable no-control-regex -- 断言前剥离 ANSI 色码 */
import { createElement } from 'react'
import { renderToString } from 'ink'
import { describe, expect, it } from 'vitest'
import { sourceLabel, type ActiveHitl } from '../src/state/blocks.js'
import { HitlPrompt, hitlCardLines, hitlHint } from '../src/ui/hitl-prompt.js'
import { COLOR } from '../src/theme.js'
import type { Line } from '../src/ui/viewport-lines.js'

function renderCard(hitl: ActiveHitl, approval: boolean): { text: string; raw: string } {
  const promptLines: Line[] = [[{ text: '黑名单命中：禁止 rm -rf *。拒绝或改用白名单命令。' }]]
  const raw = renderToString(createElement(HitlPrompt, { hitl, approval, promptLines }))
  return { text: raw.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, ''), raw }
}

const PROMPT_LINES: Line[] = [[{ text: '黑名单命中：禁止 rm -rf *。拒绝或改用白名单命令。' }]]

const SHELL_RULE: ActiveHitl = {
  callId: 'c1',
  prompt: '黑名单命中：禁止 rm -rf *。拒绝或改用白名单命令。',
  kind: 'shell_approval',
  command: 'rm -rf *',
  matchedRule: 'rm -rf *',
}

describe('sourceLabel（纯函数）', () => {
  it('shell_approval → shell::exec；其余 kind → undefined', () => {
    expect(sourceLabel('shell_approval')).toBe('shell::exec')
    expect(sourceLabel('prompt')).toBeUndefined()
    expect(sourceLabel('plan_approval')).toBeUndefined()
    expect(sourceLabel('workspace_switch')).toBeUndefined()
    expect(sourceLabel('present')).toBeUndefined()
  })
})

describe('hitlCardLines 纯行（颜色/层次）', () => {
  it('shell_approval：来源行 ghostFaint、命令 inverse、rule 行 ember（唯一暖强调）', () => {
    const lines = hitlCardLines(SHELL_RULE, true, PROMPT_LINES)
    // 标题 → 来源 → command → rule → prompt → 键位
    expect(lines[0]![0]!.text).toContain('Shell command approval')
    expect(lines[1]![0]).toMatchObject({ text: 'shell::exec', color: COLOR.ghostFaint })
    expect(lines[2]![1]).toMatchObject({ text: 'rm -rf *', inverse: true })
    expect(lines[3]![0]).toMatchObject({
      text: 'rule: blacklist · rm -rf *',
      color: COLOR.ember,
    })
    expect(lines[4]).toBe(PROMPT_LINES[0])
    expect(lines[5]![0]).toMatchObject({ dim: true })
    expect(lines[5]![0]!.text).toContain('[E] deny+explain')
  })

  it('无 matchedRule：不产 rule 行（来源/命令/键位仍在）', () => {
    const lines = hitlCardLines({ ...SHELL_RULE, matchedRule: undefined }, true, PROMPT_LINES)
    expect(lines.map((l) => l[0]!.text)).not.toContain('rule: blacklist · rm -rf *')
    expect(lines[1]![0]!.text).toBe('shell::exec')
  })

  it('非 shell 审批：无来源行、无 rule 行、键位无 [E]', () => {
    for (const kind of ['workspace_switch', 'plan_approval'] as const) {
      const lines = hitlCardLines({ callId: 'c2', prompt: '是否切换？', kind }, true, PROMPT_LINES)
      const texts = lines.map((l) => l[0]!.text)
      expect(texts.join('\n')).not.toContain('shell::exec')
      expect(texts.join('\n')).not.toContain('rule:')
      const hint = hitlHint({ callId: 'c', prompt: '', kind }, true)
      expect(hint).toContain('[Y] approve')
      expect(hint).not.toContain('[E]')
    }
  })

  it('hitlHint：prompt 品类为输入行答复提示（回归）', () => {
    expect(hitlHint({ callId: 'c3', prompt: '继续吗？', kind: 'prompt' }, false)).toContain(
      'Type your reply in the input line and press Enter; Esc interrupts',
    )
  })
})

describe('HitlPrompt 审批卡渲染（renderToString smoke）', () => {
  it('shell_approval：标题 → 来源行 → command → rule → prompt → 键位含 [E]', () => {
    const { text } = renderCard(SHELL_RULE, true)
    expect(text).toContain('⚑ Shell command approval')
    expect(text).toContain('shell::exec')
    expect(text).toContain('command: rm -rf *')
    expect(text).toContain('rule: blacklist · rm -rf *')
    expect(text).toContain('黑名单命中：禁止 rm -rf *。')
    expect(text).toContain('[E] deny+explain')
    expect(text).toContain('Esc interrupt')
    // 层次顺序：来源行在 command 之前，rule 在 command 之后
    expect(text.indexOf('shell::exec')).toBeLessThan(text.indexOf('command: rm -rf *'))
    expect(text.indexOf('command: rm -rf *')).toBeLessThan(
      text.indexOf('rule: blacklist · rm -rf *'),
    )
  })

  it('无 matchedRule：不渲染 rule 行（其余行仍在）', () => {
    const { text } = renderCard({ ...SHELL_RULE, matchedRule: undefined }, true)
    expect(text).toContain('shell::exec')
    expect(text).toContain('command: rm -rf *')
    expect(text).not.toContain('rule:')
  })

  it('非 shell 审批（workspace_switch/plan_approval）：无来源行、无 rule 行、键位无 [E]', () => {
    for (const kind of ['workspace_switch', 'plan_approval'] as const) {
      const { text } = renderCard({ callId: 'c2', prompt: '是否切换？', kind }, true)
      expect(text).not.toContain('shell::exec')
      expect(text).not.toContain('rule:')
      expect(text).not.toContain('[E] deny+explain')
      expect(text).toContain('[Y] approve')
    }
  })

  it('prompt 品类：无来源行、无 E 键位（现状回归）', () => {
    const { text } = renderCard({ callId: 'c3', prompt: '继续吗？', kind: 'prompt' }, false)
    expect(text).toContain('⚑ Agent question')
    expect(text).not.toContain('shell::exec')
    expect(text).not.toContain('[Y] approve')
    expect(text).toContain('Type your reply in the input line and press Enter; Esc interrupts')
  })
})
