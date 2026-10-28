import { describe, expect, it } from 'vitest'
import { parseWorkflowAction } from './workflow-action'

describe('/workflow grammar', () => {
  it('bare command opens the page', () => {
    expect(parseWorkflowAction('')).toEqual({ ok: true, action: { action: 'open' } })
  })

  it('parses list/status/run/stop', () => {
    expect(parseWorkflowAction('list')).toEqual({ ok: true, action: { action: 'list' } })
    expect(parseWorkflowAction('status run-1')).toEqual({
      ok: true,
      action: { action: 'status', runId: 'run-1' },
    })
    expect(parseWorkflowAction('st')).toEqual({
      ok: true,
      action: { action: 'status', runId: undefined },
    })
    expect(parseWorkflowAction('run My Graph')).toEqual({
      ok: true,
      action: { action: 'run', target: 'My Graph' },
    })
    expect(parseWorkflowAction('cancel')).toEqual({
      ok: true,
      action: { action: 'stop', runId: undefined },
    })
  })

  it('splits save into name and graph JSON', () => {
    expect(parseWorkflowAction('save Demo {"a":{"class_type":"Input"}}')).toEqual({
      ok: true,
      action: {
        action: 'save',
        name: 'Demo',
        description: '',
        promptJson: '{"a":{"class_type":"Input"}}',
      },
    })
    expect(parseWorkflowAction('save Demo')).toEqual({
      ok: true,
      action: { action: 'save', name: 'Demo', description: '' },
    })
  })

  it('explains unsupported subcommands instead of silently opening', () => {
    const parsed = parseWorkflowAction('pause')
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.message).toContain('不支持 pause')

    const unknown = parseWorkflowAction('wat')
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.message).toContain('/workflow')
  })

  it('requires a target for run/save', () => {
    expect(parseWorkflowAction('run').ok).toBe(false)
    expect(parseWorkflowAction('save').ok).toBe(false)
  })
})
