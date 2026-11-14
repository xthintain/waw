import { describe, expect, it } from 'vitest'
import {
  repairShellJsonOverEscape,
  sanitizeShellToolArgs,
  sanitizeToolCallArgs,
} from '../src/business/tools/host/repair-shell-json-escape'
import { annotateShellExecTools } from '../src/business/tools/host/annotate-shell-exec-tools'
import type { OpenAiTool } from '../src/business/tools/surface/tool-registry'

describe('repairShellJsonOverEscape', () => {
  it('剥掉 command 正文里的 JSON 过转义引号', () => {
    expect(repairShellJsonOverEscape('echo \\"hi\\"')).toBe('echo "hi"')
  })

  it('正常引号原样返回', () => {
    expect(repairShellJsonOverEscape('echo "hi"')).toBe('echo "hi"')
  })
})

describe('sanitizeToolCallArgs', () => {
  it('只处理 shell 类工具的 command 过转义', () => {
    const bad = { command: 'echo \\"x\\"', description: '测' }
    expect(sanitizeToolCallArgs('shell::exec', bad)).toEqual({
      command: 'echo "x"',
      description: '测',
    })
    expect(sanitizeToolCallArgs('misc::echo', bad)).toEqual(bad)
  })

  it('normalize apply_patch 字面量 \\n 并丢掉 --allow-empty', () => {
    const out = sanitizeToolCallArgs('cmd::apply_patch', {
      patch: '--- a/x\\n+++ b/x\\n',
      'allow-empty': true,
    }) as { patch: string }
    expect(out.patch).toContain('\n')
    expect(out.patch).not.toContain('\\n')
    expect(out).not.toHaveProperty('allow-empty')
  })

  it('sanitizeShellToolArgs 无 command 时原样', () => {
    expect(sanitizeShellToolArgs({ description: 'x' })).toEqual({ description: 'x' })
  })
})

describe('annotateShellExecTools', () => {
  const base: OpenAiTool = {
    type: 'function',
    function: {
      name: 'shell::exec',
      description: 'generic',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'cmd' },
          cwd: { type: 'string', description: 'cwd' },
        },
        required: ['command'],
      },
    },
  }

  it('把真实默认 cwd 写进 description，并声明禁止再 cd 到该路径', () => {
    const cwd = '/home/xthintain/projects/webui-agent-workspace/services/agent-service'
    const [out] = annotateShellExecTools([base], { defaultCwd: cwd, allowCustomCwd: false })
    expect(out!.function.description).toContain(cwd)
    expect(out!.function.description).toContain(`cd ${cwd}`)
    expect(out!.function.description).toMatch(/禁止/)
    expect(out!.function.description).toMatch(/忽略 cwd|相对路径/)
    const cmd = out!.function.parameters.properties!.command as { description?: string }
    expect(cmd.description).toContain(cwd)
  })

  it('allowCustomCwd=true 时提示可用 cwd 参数', () => {
    const [out] = annotateShellExecTools([base], {
      defaultCwd: '/tmp/proj',
      allowCustomCwd: true,
    })
    expect(out!.function.description).toMatch(/cwd 参数/)
  })
})
