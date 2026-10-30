/**
 * The TUI's SSE vocabulary must stay a superset of the web agent's WS one.
 *
 * WHY THIS IS A SOURCE-SCANNING TEST
 *
 * `@waw/shared-types` is the authority for `AgentStreamEvent`, but its `types`
 * entry points at `dist/`, and `pnpm -r typecheck` does not build workspace
 * dependencies first. A type-only import here would therefore make typecheck
 * depend on a previous build (or on package order), which is exactly the kind
 * of "works on my machine" the contract is supposed to prevent.
 *
 * So the contract is enforced the other way: read the authoritative source and
 * compare names. A web event added without a TUI counterpart (or a carrier
 * entry renamed) fails this test with the missing name in the message, which is
 * the same information a type error would have carried.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { WEB_EVENT_CARRIERS } from '../src/feed/events.js'

const HERE = dirname(fileURLToPath(import.meta.url))
// `src/index.ts` is a barrel (`export *` per domain); the event union itself
// lives in its domain file, which is what this test has to scan.
const SHARED_TYPES = join(HERE, '..', '..', 'packages', 'shared-types', 'src', 'agent-events.ts')

/** Every `type: '<name>'` in the `AgentStreamEvent` union, in declaration order. */
function webEventNames(): string[] {
  const source = readFileSync(SHARED_TYPES, 'utf8')
  const start = source.indexOf('export type AgentStreamEvent =')
  expect(
    start,
    'AgentStreamEvent must remain declared in shared-types/src/agent-events.ts',
  ).toBeGreaterThan(-1)
  const end = source.indexOf('export type AgentControlMessage', start)
  expect(end, 'AgentControlMessage must follow AgentStreamEvent').toBeGreaterThan(start)
  const block = source.slice(start, end)
  return [...block.matchAll(/type:\s*'([A-Za-z_]+)'/g)].map((m) => m[1]!)
}

describe('web event parity', () => {
  it('carries every web AgentStreamEvent member', () => {
    const web = webEventNames()
    const missing = web.filter((name) => !(name in WEB_EVENT_CARRIERS))
    expect(missing, `web events with no TUI carrier: ${missing.join(', ')}`).toEqual([])
  })

  it('adds nothing the web agent does not have', () => {
    const web = new Set(webEventNames())
    const extra = Object.keys(WEB_EVENT_CARRIERS).filter((name) => !web.has(name))
    expect(extra, `TUI-only event names (rename to the web name): ${extra.join(', ')}`).toEqual([])
  })

  it('maps every member to a documented carrier', () => {
    // A carrier is either a TUI event of the same name, or one of the three
    // documented projections:
    //   block   — coalesced rendering content (token/thinking/tool_call/...)
    //   history — snapshot replay (GET /events + POST /sessions/history)
    //   hitl    — TUI's name for web's `human_in_the_loop` (same payload)
    const projections = new Set(['history', 'block', 'hitl'])
    for (const carrier of Object.values(WEB_EVENT_CARRIERS)) {
      const known = projections.has(carrier) || carrier in WEB_EVENT_CARRIERS
      expect(known, `unknown carrier "${carrier}"`).toBe(true)
    }
  })
})
