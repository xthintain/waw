import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../feed/events.js'
import { createReportService } from './service.js'
import { REPORT_CAPS } from './types.js'

function workspace(): string {
  return mkdtempSync(join(tmpdir(), 'waw-report-'))
}

function harness(): {
  root: string
  events: Array<{ event: AgentEvent; sessionId?: string }>
  service: ReturnType<typeof createReportService>
} {
  const root = workspace()
  const events: Array<{ event: AgentEvent; sessionId?: string }> = []
  const service = createReportService(root, (event, sessionId) => {
    events.push({ event, sessionId })
  })
  return { root, events, service }
}

describe('report service', () => {
  it('opens a running block and persists it per session', async () => {
    const { root, events, service } = harness()
    const opened = await service.open('s1', { id: 'clean', title: '数据清洗', note: '读取源文件' })
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    expect(opened.report).toMatchObject({
      id: 'clean',
      sessionId: 's1',
      title: '数据清洗',
      status: 'running',
    })
    expect(events).toHaveLength(1)
    expect(events[0]?.event.type).toBe('report_updated')
    expect(events[0]?.sessionId).toBe('s1')

    const body = JSON.parse(readFileSync(join(root, '.waw/reports/s1.json'), 'utf8')) as {
      reports: Array<{ id: string }>
    }
    expect(body.reports.map((row) => row.id)).toEqual(['clean'])
  })

  it('reuses an id instead of opening a second block', async () => {
    const { service } = harness()
    await service.open('s1', { id: 'build', title: '构建' })
    const again = await service.open('s1', { id: 'build', title: '构建（重试）', status: 'failed' })
    const listed = await service.list('s1')
    expect(listed.ok).toBe(true)
    if (!listed.ok) return
    expect(listed.reports).toHaveLength(1)
    expect(listed.reports[0]).toMatchObject({ id: 'build', status: 'failed' })
    expect(again.ok).toBe(true)
  })

  it('updates one step in place by key and keeps its state when omitted', async () => {
    const { service } = harness()
    await service.open('s1', { id: 'job', title: 'Job' })
    await service.step('s1', { id: 'job', step: { key: 'read', label: '读取', state: 'done' } })
    await service.step('s1', { id: 'job', step: { key: 'read', label: '读取', detail: '2.1s' } })
    const read = await service.get('s1', 'job')
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.reports[0]?.steps).toEqual([
      { key: 'read', label: '读取', state: 'done', detail: '2.1s' },
    ])
  })

  it('refuses a block past the per-session cap', async () => {
    const { service } = harness()
    for (let i = 0; i < REPORT_CAPS.reports; i += 1) {
      const row = await service.open('s1', { id: `r${i}`, title: `R${i}` })
      expect(row.ok).toBe(true)
    }
    const extra = await service.open('s1', { id: 'too-many', title: 'extra' })
    expect(extra.ok).toBe(false)
  })

  it('refuses a step past the per-block cap', async () => {
    const { service } = harness()
    await service.open('s1', { id: 'job', title: 'Job' })
    for (let i = 0; i < REPORT_CAPS.steps; i += 1) {
      const row = await service.step('s1', {
        id: 'job',
        step: { key: `s${i}`, label: `Step ${i}`, state: 'pending' },
      })
      expect(row.ok).toBe(true)
    }
    const extra = await service.step('s1', {
      id: 'job',
      step: { key: 'overflow', label: 'Overflow' },
    })
    expect(extra.ok).toBe(false)
  })

  it('lists running blocks first, then by recency', async () => {
    const { service } = harness()
    await service.open('s1', { id: 'old', title: 'Old', status: 'done' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await service.open('s1', { id: 'live', title: 'Live' })
    const listed = await service.list('s1')
    expect(listed.ok).toBe(true)
    if (!listed.ok) return
    expect(listed.reports.map((row) => row.id)).toEqual(['live', 'old'])
  })

  it('keeps two conversations apart', async () => {
    const { service } = harness()
    await service.open('s1', { id: 'a', title: 'A' })
    const other = await service.list('s2')
    expect(other.ok).toBe(true)
    if (!other.ok) return
    expect(other.reports).toEqual([])
  })
})
