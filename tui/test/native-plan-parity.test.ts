// Cross-language parity for `cmd::plan::get`: the TS `summaryForModel` is the
// reference, the sidecar reads the same authoritative plan file. Comparing the
// pretty text (not only parsed JSON) keeps key order and omitted optionals honest.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import type { Plan } from '../src/plugins/plan/store.js'
import { summaryForModel } from '../src/plugins/plan/tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-plan-'))
let client: WawTools | null = null

function parse(result: CallToolResult): unknown {
  const text = result.content.find((block) => block.type === 'text')?.text
  if (!text) return null
  if (result.isError === true) return text
  return JSON.parse(text) as unknown
}

function textOf(result: CallToolResult): string {
  return result.content.find((block) => block.type === 'text')?.text ?? ''
}

function writePlan(plan: Plan | null): string {
  const dir = join(root, `case-${Math.random().toString(36).slice(2)}`)
  mkdirSync(join(dir, '.waw', 'plans'), { recursive: true })
  if (plan) {
    writeFileSync(join(dir, '.waw', 'plans', 's1.json'), JSON.stringify(plan), 'utf8')
  }
  return dir
}

function expectedFor(workspace: string): unknown {
  try {
    return summaryForModel(
      JSON.parse(readFileSync(join(workspace, '.waw', 'plans', 's1.json'), 'utf8')) as Plan,
    )
  } catch {
    return summaryForModel(null)
  }
}

async function rustCall(workspace: string): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call('cmd::plan::get', { __sessionId: 's1' }, { workspaceRoot: workspace })
}

beforeAll(() => {
  if (binary) client = new WawTools(binary)
})

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!binary)('cmd::plan::get parity', () => {
  it('matches summaryForModel for an active nested plan', async () => {
    const plan: Plan = {
      id: 'p1',
      sessionId: 's1',
      kind: 'feature',
      weight: 'standard',
      title: 'Ship the reader',
      objective: 'Ship it',
      status: 'active',
      planDir: '.waw/plans/p1',
      createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z',
      todos: [
        {
          id: 't1',
          order: 1,
          title: 'Locate',
          mustComplete: true,
          status: 'in_progress',
          scaffoldStep: 'write-plan',
          detailAnchor: '',
          stage: 'locate',
        },
        {
          id: 't2',
          order: 2,
          title: 'Group',
          mustComplete: true,
          status: 'pending',
          scaffoldStep: 'implement',
          detailAnchor: '',
          stage: 'implement',
        },
        {
          id: 't3',
          order: 3,
          parentId: 't2',
          title: 'Inner',
          mustComplete: true,
          status: 'completed',
          scaffoldStep: 'fix',
          detailAnchor: '',
          stage: 'implement',
        },
      ],
    }
    const workspace = writePlan(plan)
    const rust = await rustCall(workspace)
    const expected = expectedFor(workspace)
    expect(parse(rust)).toEqual(expected)
    expect(textOf(rust)).toBe(JSON.stringify(expected, null, 2))
  })

  it('returns plan:null when the session has no plan', async () => {
    const workspace = writePlan(null)
    const rust = await rustCall(workspace)
    expect(parse(rust)).toEqual({ plan: null })
    expect(textOf(rust)).toBe(JSON.stringify({ plan: null }, null, 2))
  })

  it('returns plan:null for a cleared plan', async () => {
    const plan: Plan = {
      id: 'p1',
      sessionId: 's1',
      kind: 'project',
      title: 'Old',
      objective: 'Old',
      status: 'cleared',
      planDir: '.waw/plans/p1',
      createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z',
      todos: [],
    }
    const workspace = writePlan(plan)
    const rust = await rustCall(workspace)
    expect(parse(rust)).toEqual({ plan: null })
  })
})
