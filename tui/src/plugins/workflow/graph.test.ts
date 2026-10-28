/**
 * The graph pieces: validation, incremental patches, fill slots, execution.
 *
 * These are ports, so the cases worth pinning are the ones the web agent's own
 * tests pin — a cycle, a type mismatch, a patch that must not be written, a
 * diamond that only runs in dependency order — plus the single-process
 * difference: cancellation arrives as a signal, not a killed child.
 */
import { describe, expect, it } from 'vitest'
import type { BundledNested } from '../../plugin/bundled.js'
import { executeWorkflowGraph } from './execute-graph.js'
import { applyFills, extractFillSlots } from './fill-slots.js'
import { applyWorkflowPatch } from './patch.js'
import type { WorkflowPrompt } from './types.js'
import { topoSort, validateWorkflowPrompt } from './validate.js'

const text = (t: string): WorkflowPrompt => ({
  '1': { class_type: 'InputText', inputs: { text: t } },
})

const diamond: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: 'left' } },
  '2': { class_type: 'InputText', inputs: { text: 'right' } },
  '3': {
    class_type: 'TextCombine',
    inputs: { text_a: ['1', 0], text_b: ['2', 0], separator: '+' },
  },
  '4': { class_type: 'Output', inputs: { value: ['3', 0], key: 'joined' } },
}

const okNested: BundledNested = async () => ({ ok: true, text: 'done' })

describe('validateWorkflowPrompt', () => {
  it('accepts a linked diamond and returns a usable order', () => {
    const r = validateWorkflowPrompt(diamond)
    expect(r.ok).toBe(true)
    expect(r.order).toEqual(['1', '2', '3', '4'])
  })

  it('requires a node to be useful', () => {
    const r = validateWorkflowPrompt({ '1': { class_type: 'Agent', inputs: {} } })
    expect(r.ok).toBe(false)
    expect(r.errors?.join(' ')).toContain('missing required input "prompt"')
  })

  it('rejects a dangling link and a slot out of range', () => {
    const r = validateWorkflowPrompt({
      '1': { class_type: 'Output', inputs: { value: ['9', 0] } },
      '2': { class_type: 'Output', inputs: { value: ['1', 5] } },
    })
    expect(r.ok).toBe(false)
    expect(r.errors?.join(' ')).toContain('link to missing node 9')
    expect(r.errors?.join(' ')).toContain('slot 5 out of range')
  })

  it('rejects a type mismatch', () => {
    const r = validateWorkflowPrompt({
      '1': { class_type: 'InputText', inputs: { text: 'x' } },
      '2': { class_type: 'Switch', inputs: { condition: ['1', 0], a: 1, b: 2 } },
    })
    expect(r.ok).toBe(false)
    expect(r.errors?.join(' ')).toContain('type mismatch')
  })

  it('rejects a cycle', () => {
    const cyclic: WorkflowPrompt = {
      '1': { class_type: 'Note', inputs: { value: ['2', 0] } },
      '2': { class_type: 'Note', inputs: { value: ['1', 0] } },
    }
    expect(topoSort(cyclic)).toBeNull()
    expect(validateWorkflowPrompt(cyclic).errors).toContain('graph contains a cycle')
  })

  it('refuses an unknown class_type and an empty graph', () => {
    expect(validateWorkflowPrompt({}).ok).toBe(false)
    expect(
      validateWorkflowPrompt({ '1': { class_type: 'Nope', inputs: {} } }).errors?.[0],
    ).toContain('unknown class_type')
  })
})

describe('applyWorkflowPatch', () => {
  it('applies incremental ops without rebuilding the graph', () => {
    const r = applyWorkflowPatch({
      prompt: text('a'),
      ops: [
        { op: 'addNode', nodeId: '2', class_type: 'Output', inputs: { value: ['1', 0] } },
        { op: 'setInput', nodeId: '1', field: 'text', value: 'b' },
      ],
    })
    expect(r.applied).toBe(2)
    expect(r.errors).toBeUndefined()
    expect(r.prompt?.['1']?.inputs?.text).toBe('b')
    expect(r.validation?.ok).toBe(true)
  })

  it('skips a non-fatal op and reports it; a fatal one is an error', () => {
    const r = applyWorkflowPatch({
      prompt: text('a'),
      ops: [
        { op: 'addNode', nodeId: '1', class_type: 'InputText' },
        { op: 'addNode', nodeId: '2', class_type: 'NoSuchKind' },
      ],
    })
    expect(r.applied).toBe(0)
    expect(r.skipped?.[0]).toContain('已存在')
    expect(r.ok).toBe(false)
    expect(r.errors?.[0]).toContain('unknown class_type')
  })

  it('renameNode moves links with the node', () => {
    const r = applyWorkflowPatch({
      prompt: diamond,
      ops: [{ op: 'renameNode', nodeId: '1', newId: 'ten' }],
    })
    expect(r.prompt?.['3']?.inputs?.text_a).toEqual(['ten', 0])
    expect(r.prompt?.['ten']?.class_type).toBe('InputText')
  })

  it('removeNode strips downstream references unless strict', () => {
    const stripped = applyWorkflowPatch({
      prompt: diamond,
      ops: [{ op: 'removeNode', nodeId: '1' }],
    })
    expect(stripped.prompt?.['3']?.inputs?.text_a).toBeUndefined()

    const strict = applyWorkflowPatch({
      prompt: diamond,
      ops: [{ op: 'removeNode', nodeId: '1', strict: true }],
    })
    expect(strict.ok).toBe(false)
    expect(strict.errors?.[0]).toContain('仍被下游引用')
  })

  it('updateNode with replaceAll drops the fields it did not list', () => {
    const r = applyWorkflowPatch({
      prompt: text('a'),
      ops: [{ op: 'updateNode', nodeId: '1', inputs: { text: 'z' }, replaceAll: true }],
    })
    expect(r.prompt?.['1']?.inputs).toEqual({ text: 'z' })
  })
})

describe('fill slots', () => {
  it('offers input-node literals and skips links', () => {
    const slots = extractFillSlots({
      '1': { class_type: 'InputText', inputs: { text: 'hello' } },
      '2': { class_type: 'InputInt', inputs: { value: 3 } },
      '3': { class_type: 'Agent', inputs: { prompt: ['1', 0] } },
    })
    expect(slots.map((s) => s.key)).toEqual(['1.text', '2.value'])
    expect(slots[1]?.valueType).toBe('number')
  })

  it('writes fills by key and leaves links alone', () => {
    const prompt: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: ['2', 0] } },
      '2': { class_type: 'InputText', inputs: { text: 'old' } },
    }
    const next = applyFills(prompt, { '1.text': 'ignored', '2.text': 'new', '9.x': 'unknown' })
    expect(next['1']?.inputs?.text).toEqual(['2', 0])
    expect(next['2']?.inputs?.text).toBe('new')
    // The original graph is untouched.
    expect(prompt['2']?.inputs?.text).toBe('old')
  })
})

describe('executeWorkflowGraph', () => {
  it('runs in dependency order and collects Output values', async () => {
    const progress: string[] = []
    const r = await executeWorkflowGraph({
      runId: 'r1',
      prompt: diamond,
      order: validateWorkflowPrompt(diamond).order!,
      network: 'allow',
      signal: new AbortController().signal,
      nested: okNested,
      callTool: async () => ({ content: [{ type: 'text', text: 't' }] }),
      onProgress: (s) => progress.push(s.currentNodeId ?? ''),
    })
    expect(r.status).toBe('completed')
    expect(r.outputs).toEqual({ joined: 'left+right' })
    expect(progress.indexOf('3')).toBeGreaterThan(progress.indexOf('1'))
    expect(progress.indexOf('3')).toBeGreaterThan(progress.indexOf('2'))
  })

  it('fails the run when a node fails and marks the rest skipped', async () => {
    let last: { nodes: { status: string }[] } | undefined
    const r = await executeWorkflowGraph({
      runId: 'r2',
      prompt: {
        '1': { class_type: 'Tool', inputs: { name: 'shell::exec' } },
        '2': { class_type: 'Output', inputs: { value: ['1', 0] } },
      },
      order: ['1', '2'],
      network: 'allow',
      signal: new AbortController().signal,
      nested: okNested,
      callTool: async () => ({ content: [{ type: 'text', text: 'boom' }], isError: true }),
      onProgress: (s) => {
        last = s
      },
    })
    expect(r.status).toBe('failed')
    expect(r.error).toContain('boom')
    expect(last?.nodes.map((n) => n.status)).toEqual(['failed', 'skipped'])
  })

  it('refuses the network for a Tool node when the run says deny', async () => {
    const r = await executeWorkflowGraph({
      runId: 'r3',
      prompt: { '1': { class_type: 'Tool', inputs: { name: 'web::fetch' } } },
      order: ['1'],
      network: 'deny',
      signal: new AbortController().signal,
      nested: okNested,
      callTool: async () => ({ content: [{ type: 'text', text: 'should not run' }] }),
    })
    expect(r.status).toBe('failed')
    expect(r.error).toContain('network denied')
  })

  it('reports cancellation when the signal is already aborted', async () => {
    const abort = new AbortController()
    abort.abort()
    const r = await executeWorkflowGraph({
      runId: 'r4',
      prompt: text('x'),
      order: ['1'],
      network: 'allow',
      signal: abort.signal,
      nested: okNested,
      callTool: async () => ({ content: [] }),
    })
    expect(r.status).toBe('cancelled')
  })
})
