import { describe, expect, it } from 'vitest'
import { ToolRegistry } from './tool-registry.js'
import type { ToolDefinition, ToolHandler } from './types.js'

const defs: ToolDefinition = {
  name: 'misc::echo',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
}
const handler: ToolHandler = async (args) => ({
  content: [{ type: 'text', text: String(args.text) }],
})

describe('ToolRegistry', () => {
  it('registers and looks up a tool', () => {
    const r = new ToolRegistry()
    r.register(defs, handler)
    expect(r.get('misc::echo')?.definition.name).toBe('misc::echo')
    expect(r.list()).toHaveLength(1)
  })

  it('rejects duplicate registration', () => {
    const r = new ToolRegistry()
    r.register(defs, handler)
    expect(() => r.register(defs, handler)).toThrow(/already registered/)
  })

  it('unregisters and maps to OpenAI tools', () => {
    const r = new ToolRegistry()
    r.register(defs, handler)
    expect(r.toOpenAiTools()[0]?.function.name).toBe('misc::echo')
    expect(r.unregister('misc::echo')).toBe(true)
    expect(r.list()).toHaveLength(0)
  })

  it('offers the usage note with the description, not instead of it', () => {
    const r = new ToolRegistry()
    r.register({ ...defs, description: 'what it is', usage: 'when to use it' }, handler)
    expect(r.toOpenAiTools()[0]?.function.description).toBe('what it is\n\n用法：when to use it')
  })
})
