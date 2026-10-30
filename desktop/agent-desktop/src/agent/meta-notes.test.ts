/**
 * 切换记账（模型 / 推理档位）不进对话正文——picker 已经显示新目标，
 * 每次切换都追加一行 `（提示）…` 只是噪音；其它 meta 仍然要显示。
 */
import { describe, expect, it } from 'vitest'
import { isSwitchNote } from './meta-notes'

describe('isSwitchNote', () => {
  it('recognises model switch notes', () => {
    expect(isSwitchNote('llm → claude-sonnet (anthropic)（下一轮生效）')).toBe(true)
  })

  it('recognises reasoning switch notes', () => {
    expect(isSwitchNote('reasoning → low')).toBe(true)
    expect(isSwitchNote('  reasoning → off  ')).toBe(true)
  })

  it('keeps anything else in the transcript', () => {
    expect(isSwitchNote('已达 90% 硬上限，已同步压缩')).toBe(false)
    expect(isSwitchNote('插件 xxx 启动失败')).toBe(false)
    expect(isSwitchNote('reasoning 已关闭')).toBe(false)
    expect(isSwitchNote('')).toBe(false)
  })
})
