import { describe, expect, it } from 'vitest'
import type { WorkflowPrompt } from '@waw/shared-types'
import { buildNodeDisplayList } from '../src/components/workflows/node-display'

describe('buildNodeDisplayList', () => {
  it('Tool shell_exec 节点标记为 script 并抽出命令', () => {
    const prompt: WorkflowPrompt = {
      '1': {
        class_type: 'Tool',
        inputs: {
          name: 'shell::exec',
          args: { command: 'echo hello && date' },
        },
      },
      '2': {
        class_type: 'Agent',
        inputs: { prompt: ['1', 0] },
      },
    }
    const list = buildNodeDisplayList(prompt, [
      { id: '1', classType: 'Tool', status: 'completed' },
      { id: '2', classType: 'Agent', status: 'running' },
    ])
    expect(list[0]?.kind).toBe('script')
    expect(list[0]?.primaryText).toBe('echo hello && date')
    expect(list[1]?.kind).toBe('agent')
    expect(list[1]?.primaryText).toContain('← 1[0]')
  })
})
