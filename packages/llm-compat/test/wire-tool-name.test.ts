import { describe, expect, it } from 'vitest'
import type { LlmMessage, LlmOpenAiTool } from '../src/types'
import {
  WIRE_TOOL_NAME_PATTERN,
  collectCanonicalToolNames,
  createWireToolNameMap,
} from '../src/wire/tool-name'
import { buildAnthropicBody } from '../src/wire/anthropic-messages'
import { buildResponsesBody } from '../src/wire/responses-request'

const ILLEGAL_SAMPLES = [
  'misc::echo',
  'cmd::plan::create',
  'shell::exec',
  'workspace.read/image',
  'plugin@hub/install',
  'fs write file',
]

describe('wire tool name map', () => {
  it('已合法的名字保持原样', () => {
    const map = createWireToolNameMap(['echo', 'web-search', 'read_file'])
    expect(map.encode('echo')).toBe('echo')
    expect(map.encode('web-search')).toBe('web-search')
    expect(map.encode('read_file')).toBe('read_file')
    expect(map.decode('echo')).toBe('echo')
  })

  it('任意非法字符都压成 pattern，不写死 ::', () => {
    const map = createWireToolNameMap(ILLEGAL_SAMPLES)
    for (const canonical of ILLEGAL_SAMPLES) {
      const wire = map.encode(canonical)
      expect(wire).toMatch(WIRE_TOOL_NAME_PATTERN)
      expect(map.decode(wire)).toBe(canonical)
    }
    expect(map.encode('misc::echo')).toBe('misc-echo')
    expect(map.encode('cmd::plan::create')).toBe('cmd-plan-create')
    expect(map.encode('workspace.read/image')).toBe('workspace-read-image')
    expect(map.encode('plugin@hub/install')).toBe('plugin-hub-install')
    expect(map.encode('fs write file')).toBe('fs-write-file')
  })

  it('sanitize 碰撞时后缀区分，decode 仍回到各自 canonical', () => {
    const map = createWireToolNameMap(['web-search', 'web::search'])
    expect(map.encode('web-search')).toBe('web-search')
    const aliased = map.encode('web::search')
    expect(aliased).toMatch(WIRE_TOOL_NAME_PATTERN)
    expect(aliased).not.toBe('web-search')
    expect(map.decode(aliased)).toBe('web::search')
    expect(map.decode('web-search')).toBe('web-search')
  })

  it('从 tools + 历史 tool_calls 收集 canonical', () => {
    const tools: LlmOpenAiTool[] = [
      { type: 'function', function: { name: 'misc::echo', parameters: {} } },
    ]
    const messages: LlmMessage[] = [
      {
        role: 'assistant',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'shell::exec', arguments: '{}' } },
        ],
      },
    ]
    expect(collectCanonicalToolNames(tools, messages)).toEqual(['misc::echo', 'shell::exec'])
  })
})

describe('anthropic / responses 共用同一套映射', () => {
  const tools: LlmOpenAiTool[] = [
    { type: 'function', function: { name: 'misc::echo', parameters: { type: 'object' } } },
    {
      type: 'function',
      function: { name: 'workspace.read/image', parameters: { type: 'object' } },
    },
  ]

  it('tools[].name 两边一致且合法', () => {
    const responses = buildResponsesBody('m', 0.2, [{ role: 'user', content: 'hi' }], tools)
    const anthropic = buildAnthropicBody('m', 0.2, [{ role: 'user', content: 'hi' }], tools)
    const rNames = (responses.tools as Array<{ name: string }>).map((t) => t.name)
    const aNames = (anthropic.tools as Array<{ name: string }>).map((t) => t.name)
    expect(rNames).toEqual(aNames)
    expect(rNames).toEqual(['misc-echo', 'workspace-read-image'])
    for (const n of rNames) expect(n).toMatch(WIRE_TOOL_NAME_PATTERN)
  })
})
