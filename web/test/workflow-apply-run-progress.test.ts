import { describe, expect, it } from 'vitest'
import {
  mapRunProgressTones,
  toneForNodeStatus,
} from '../src/components/workflows/canvas/apply-run-progress'

describe('apply-run-progress', () => {
  it('toneForNodeStatus', () => {
    expect(toneForNodeStatus('running')).toBe('running')
    expect(toneForNodeStatus(undefined)).toBe('idle')
  })

  it('mapRunProgressTones', () => {
    const m = mapRunProgressTones(
      ['1', '2', '3'],
      [
        { id: '1', classType: 'InputText', status: 'completed' },
        { id: '2', classType: 'Agent', status: 'running' },
      ],
    )
    expect(m['1']).toBe('completed')
    expect(m['2']).toBe('running')
    expect(m['3']).toBe('idle')
  })
})
