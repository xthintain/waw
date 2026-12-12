// Freeze the model-visible tool catalogue.
//
// Every Rust migration phase claims "definitions do not change". This test is
// what makes that claim checkable: it hashes name/description/usage/schema/
// source/scope/category for every registered desktop tool. A rename, a
// reworded description, a relaxed enum or a dropped `required` field fails
// here even if the handler still runs.
//
// To regenerate after an INTENTIONAL definition change:
//   UPDATE_TOOL_SNAPSHOT=1 pnpm --filter @waw/tui test -- tool-catalog.snapshot.test.ts
// Review the JSON diff before committing: the fixture is the contract.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createComposition } from '../src/agent/composition.js'
import { loadConfig } from '../src/config/index.js'

type SnapshotRow = { name: string; digest: string }
type Snapshot = {
  schema: 'waw-tool-catalog/1'
  count: number
  digest: string
  tools: SnapshotRow[]
}

const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'tool-catalog.snapshot.json',
)

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function buildSnapshot(): Snapshot {
  const composition = createComposition(loadConfig(), {
    mode: 'desktop',
    // `host::restart` is registered only when the host supplies the port.
    hostRestart: { restart: async () => ({ ok: false as const, reason: 'snapshot' }) },
  })
  const rows = composition.registry
    .list()
    .map((definition) => ({
      name: definition.name,
      digest: digest({
        name: definition.name,
        description: definition.description,
        usage: definition.usage ?? null,
        inputSchema: definition.inputSchema,
        source: definition.source ?? null,
        scope: definition.scope ?? null,
        category: definition.category ?? null,
      }),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  composition.bundled.dispose()
  return {
    schema: 'waw-tool-catalog/1',
    count: rows.length,
    digest: digest(rows),
    tools: rows,
  }
}

describe('desktop tool catalogue snapshot', () => {
  it('matches the frozen definitions', () => {
    const actual = buildSnapshot()
    if (process.env.UPDATE_TOOL_SNAPSHOT === '1') {
      mkdirSync(dirname(fixturePath), { recursive: true })
      writeFileSync(fixturePath, `${JSON.stringify(actual, null, 2)}\n`)
    }
    expect(existsSync(fixturePath), `missing ${fixturePath}; run with UPDATE_TOOL_SNAPSHOT=1`).toBe(
      true,
    )
    const expected = JSON.parse(readFileSync(fixturePath, 'utf8')) as Snapshot
    // Compare the whole document so count and per-tool digests both fail.
    expect(actual).toEqual(expected)
  })
})
