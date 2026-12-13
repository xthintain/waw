#!/usr/bin/env node
// Read-only contract capture: runs the existing TUI composition and freezes the
// full 121-entry tool catalogue plus the two service `/health` bodies.
//
// It never edits TypeScript sources and never touches
// `tui/test/fixtures/tool-catalog.snapshot.json` (that fixture stays the TUI
// test's own contract; this one is the full-definition Rust fixture).
//
// Usage (from the repo root):
//   bash scripts/contracts/capture.sh            # write fixtures
//   bash scripts/contracts/capture.sh --check    # fail if fixtures are stale
//
// The config directory is redirected to a fresh temp dir so a capture never
// reads or writes the user's `~/.waw/tui`.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format as formatPrettier, resolveConfig } from 'prettier'

/** Frozen count from SPEC.md §A4 / TASKS.md T002. */
const EXPECTED_TOOL_COUNT = 121

/** Canonical row order recorded in the fixture header. */
const CANONICAL_ORDER = 'name-asc-code-unit'

type ToolSource = 'builtin' | 'mcp' | 'skill' | 'plugin'
type ToolScope = 'host' | 'workspace'

/** Fields frozen by `tui/test/tool-catalog.snapshot.test.ts` (plus the schema). */
interface CatalogDefinition {
  name: string
  description?: string
  usage?: string
  inputSchema: unknown
  source?: ToolSource
  scope?: ToolScope
  category?: string
}

interface CatalogRow {
  name: string
  description: string | null
  usage: string | null
  inputSchema: unknown
  source: ToolSource | null
  scope: ToolScope | null
  category: string | null
}

interface ToolCatalogFixture {
  schema: 'waw-tool-catalog-full/1'
  count: number
  order: string
  tools: CatalogRow[]
}

interface HealthBody {
  status: 'ok'
  requestId: string
  service: 'auth-service' | 'gateway'
}

interface HealthFixture {
  schema: 'waw-health-bodies/1'
  normalization: {
    allowList: string[]
    replacement: string
    note: string
  }
  endpoints: {
    authService: { method: 'GET'; path: '/health'; status: 200; body: HealthBody }
    gateway: { method: 'GET'; path: '/health'; status: 200; body: HealthBody }
  }
  sources: {
    authService: string
    gateway: string
  }
}

function repoRoot(): string {
  // scripts/contracts/<this file> → repo root
  return fileURLToPath(new URL('../..', import.meta.url))
}

function sortByName<T extends { name: string }>(rows: T[]): T[] {
  // Code-unit comparison, not localeCompare: the fixture must not depend on the
  // machine's ICU collation. For this catalogue it matches the TUI snapshot
  // order (which uses localeCompare and is already sorted this way).
  return [...rows].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

function toRow(definition: CatalogDefinition): CatalogRow {
  const schema = definition.inputSchema
  if (
    typeof schema !== 'object' ||
    schema === null ||
    (schema as { type?: unknown }).type !== 'object'
  ) {
    throw new Error(`tool ${definition.name}: inputSchema.type must be "object"`)
  }
  return {
    name: definition.name,
    description: definition.description ?? null,
    usage: definition.usage ?? null,
    inputSchema: schema,
    source: definition.source ?? null,
    scope: definition.scope ?? null,
    category: definition.category ?? null,
  }
}

async function captureToolCatalog(): Promise<ToolCatalogFixture> {
  const tempConfigDir = mkdtempSync(join(tmpdir(), 'waw-contract-capture-'))
  process.env.TUI_CONFIG_DIR = tempConfigDir
  // Keep any workspace-scoped mechanism state inside the temp dir as well.
  process.env.WAW_WS_ROOT = join(tempConfigDir, 'workspace')

  const compositionPath = join(repoRoot(), 'tui/src/agent/composition.ts')
  const configPath = join(repoRoot(), 'tui/src/config/index.ts')
  const { createComposition } = await import(compositionPath)
  const { loadConfig } = await import(configPath)

  const composition = createComposition(loadConfig(), {
    mode: 'desktop',
    // `host::restart` is registered only when the host supplies the port.
    hostRestart: { restart: async () => ({ ok: false as const, reason: 'capture' }) },
  })
  try {
    const definitions: CatalogDefinition[] = composition.registry.list()
    const names = definitions.map((definition) => definition.name)
    if (new Set(names).size !== names.length) {
      throw new Error('tool catalogue contains duplicate names')
    }
    if (definitions.length !== EXPECTED_TOOL_COUNT) {
      throw new Error(
        `expected ${EXPECTED_TOOL_COUNT} tool definitions, got ${definitions.length}; ` +
          'the catalogue changed — review the diff before updating the fixture',
      )
    }
    const tools = sortByName(definitions.map(toRow))
    return {
      schema: 'waw-tool-catalog-full/1',
      count: tools.length,
      order: CANONICAL_ORDER,
      tools,
    }
  } finally {
    composition.bundled.dispose()
  }
}

function captureHealth(): HealthFixture {
  // Frozen from the two controllers; requestId is the ONLY value a conformance
  // run may normalize. Sample ids are valid UUID v4 values (Fastify genReqId).
  return {
    schema: 'waw-health-bodies/1',
    normalization: {
      allowList: ['requestId'],
      replacement: '<per-request>',
      note: 'Only the Fastify per-request id may differ between Node and Rust; status and service must match literally.',
    },
    endpoints: {
      authService: {
        method: 'GET',
        path: '/health',
        status: 200,
        body: {
          status: 'ok',
          requestId: '0f8fad5b-d9cb-469f-a165-70867728950e',
          service: 'auth-service',
        },
      },
      gateway: {
        method: 'GET',
        path: '/health',
        status: 200,
        body: {
          status: 'ok',
          requestId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
          service: 'gateway',
        },
      },
    },
    sources: {
      authService: 'services/auth-service/src/api/health.controller.ts',
      gateway: 'services/gateway/src/api/health.controller.ts',
    },
  }
}

async function renderJson(path: string, document: unknown): Promise<string> {
  // Format with the repo's Prettier config so capture output and `--check`
  // agree with `pnpm format:check` (the JSON is a committed fixture). The
  // programmatic API does not discover `.prettierrc` on its own.
  const raw = `${JSON.stringify(document, null, 2)}\n`
  const options = (await resolveConfig(path)) ?? {}
  return formatPrettier(raw, { ...options, filepath: path })
}

async function emit(path: string, document: unknown, check: boolean): Promise<boolean> {
  const text = await renderJson(path, document)
  if (check) {
    if (!existsSync(path)) {
      process.stderr.write(`stale contract fixture: missing ${path}\n`)
      return false
    }
    if (readFileSync(path, 'utf8') !== text) {
      process.stderr.write(`stale contract fixture: ${path}\n`)
      return false
    }
    return true
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  process.stdout.write(`wrote ${path}\n`)
  return true
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check')
  const fixturesDir = join(repoRoot(), 'docx/fixtures/contracts')

  const catalog = await captureToolCatalog()
  const health = captureHealth()

  const catalogOk = await emit(join(fixturesDir, 'tool-catalog.json'), catalog, check)
  const healthOk = await emit(join(fixturesDir, 'health.json'), health, check)

  process.stdout.write(
    `${catalog.schema}: ${catalog.count} tools (${catalog.order})\n` +
      `${health.schema}: auth-service + gateway, normalization=[${health.normalization.allowList.join(', ')}]\n`,
  )

  if (!catalogOk || !healthOk) {
    process.exitCode = 1
  }
}

await main()
