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
})
