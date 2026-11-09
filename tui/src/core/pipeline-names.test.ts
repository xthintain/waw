/**
 * The pipeline names are the plugin-facing contract, so the list is pinned twice:
 * once as the literal the docs promise, once against the map the bridge resolves
 * through. An added name that misses either side is a seam an author cannot see
 * or a request the build refuses.
 */
import { describe, expect, it } from 'vitest'
import { PIPELINE_DOCS, PIPELINE_LIST, PIPELINE_NAMES } from './pipeline-names.js'

/** What `docs/plans/tui-plugin-parity.md` documents, in its order. */
const DOCUMENTED = [
  'itemToBlock',
  'toolCall',
  'inputEnrich',
  'promptBuild',
  'turnStart',
  'toolApproval',
  'compactionPolicy',
  'turnEnd',
  'runEnd',
  'continuation',
  'wakeInject',
  'eventOut',
] as const

describe('the declared pipeline names', () => {
  it('are exactly the twelve the plan documents, in order', () => {
    expect([...PIPELINE_LIST]).toEqual([...DOCUMENTED])
  })

  it('map to themselves, so a key and a value cannot drift', () => {
    expect(Object.values(PIPELINE_NAMES)).toEqual([...DOCUMENTED])
    for (const [key, value] of Object.entries(PIPELINE_NAMES)) expect(value).toBe(key)
  })

  it('are declared once each', () => {
    expect(new Set(PIPELINE_LIST).size).toBe(PIPELINE_LIST.length)
    expect(PIPELINE_DOCS).toHaveLength(PIPELINE_LIST.length)
  })

  it('each carry a note, so /plugins can say what a seam is for', () => {
    for (const doc of PIPELINE_DOCS) {
      expect(doc.note.trim().length, doc.name).toBeGreaterThan(0)
    }
  })
})
