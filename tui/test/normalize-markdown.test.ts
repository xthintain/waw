import { describe, expect, it } from 'vitest'
import { normalizeAssistantMarkdown } from '../src/lib/normalize-markdown.js'

describe('normalizeAssistantMarkdown — labels vs prose', () => {
  it('keeps 对话总结： as a label bullet instead of splitting 总结 out', () => {
    const input = [
      '用户要求：修复 dog 执行层。',
      '干了什么：进入沙盒，确认 agent_key 为 0 字节占位。',
      '对话总结：没有新代码落地，计划 `42b8c1c4603d40d7` 的 `t5` 仍未关闭。',
    ].join('\n')

    const out = normalizeAssistantMarkdown(input)

    expect(out).not.toContain('\n对话\n')
    expect(out).toContain('- **对话总结**：没有新代码落地')
    expect(out.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(3)
  })

  it('still splits a glued section heading that follows punctuation', () => {
    const out = normalizeAssistantMarkdown('部署完成。总结：三步改动已明确。')
    expect(out).toContain('部署完成。\n\n总结：三步改动已明确。')
  })

  it('does not turn a prose sentence with three inline codes into list items', () => {
    const line =
      '总结：没有新代码落地，计划 `42b8c1c4603d40d7` 的 `t5` 仍未关闭，`/tmp/vllm-wip-backup/` 请勿删除。'

    const out = normalizeAssistantMarkdown(line)

    expect(out).not.toContain('- `42b8c1c4603d40d7`')
    expect(out).not.toContain('- `/tmp/vllm-wip-backup/`')
    expect(out).toContain(line)
  })

  it('still expands a real comma-separated code list', () => {
    const out = normalizeAssistantMarkdown('支持：`read` 读取，`write` 写入，`remove` 删除')

    expect(out).toContain('- `read` — 读取')
    expect(out).toContain('- `write` — 写入')
    expect(out).toContain('- `remove` — 删除')
  })

  it('does not split prose at a second colon', () => {
    const line =
      '结论：我上次判断有误：这台机器上确实有 kaggle CLI，只是它没有放进 `PATH`，所以 `which kaggle` 找不到它。'
    expect(normalizeAssistantMarkdown(line)).toBe(line)
  })

  it('still splits a glued second label that is a known label word', () => {
    const out = normalizeAssistantMarkdown('已完成：修复 pyproject 原因：PATH 里没有它')
    expect(out).toBe('已完成：修复 pyproject\n\n原因：PATH 里没有它')
  })

  it('keeps the blank line between a paragraph and an existing list', () => {
    const out = normalizeAssistantMarkdown('这一段写完了。\n\n- 列表项：内容')
    expect(out).toBe('这一段写完了。\n\n- 列表项：内容')
  })
})
