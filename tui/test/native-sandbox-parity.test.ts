// Rust contract and regression tests for `sandbox::envd`. A fake docker CLI
// keeps the test offline and verifies every subcommand and error JSON shape.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { writeFakeBin } from './fake-bin.js'

const binary = resolveWawToolsBinary()
const base = mkdtempSync(join(tmpdir(), 'waw-sandbox-parity-'))
const binDir = join(base, 'bin')
const root = join(base, 'ws')
const originalPath = process.env.PATH
mkdirSync(binDir, { recursive: true })
writeFakeBin(binDir, 'docker', {
  sh: `#!/bin/sh
if [ -f "$PWD/fail-docker" ]; then echo "docker daemon down" >&2; exit 1; fi
case "$1" in
  ps) if [ -f "$PWD/no-container" ]; then exit 0; fi; echo 'id123|running|Up 1 minute|envd-debug' ;;
  start) echo started ;;
  run) echo created ;;
  logs) echo 'line1'; echo 'err1' >&2 ;;
  stop) echo stopped ;;
  restart) echo restarted ;;
  *) echo "unknown docker $*" >&2; exit 1 ;;
esac
`,
  node: String.raw`import { existsSync } from 'node:fs'
import { join } from 'node:path'

const cwd = process.cwd()
const args = process.argv.slice(2)
if (existsSync(join(cwd, 'fail-docker'))) {
  process.stderr.write('docker daemon down\n')
  process.exit(1)
}
switch (args[0]) {
  case 'ps':
    if (existsSync(join(cwd, 'no-container'))) process.exit(0)
    process.stdout.write('id123|running|Up 1 minute|envd-debug\n')
    break
  case 'start':
    process.stdout.write('started\n')
    break
  case 'run':
    process.stdout.write('created\n')
    break
  case 'logs':
    process.stdout.write('line1\n')
    process.stderr.write('err1\n')
    break
  case 'stop':
    process.stdout.write('stopped\n')
    break
  case 'restart':
    process.stdout.write('restarted\n')
    break
  default:
    process.stderr.write('unknown docker ' + args.join(' ') + '\n')
    process.exit(1)
}
`,
})
process.env.PATH = originalPath ? `${binDir}${delimiter}${originalPath}` : binDir
const client = binary ? new WawTools(binary) : null

afterAll(() => {
  client?.close()
  if (originalPath == null) delete process.env.PATH
  else process.env.PATH = originalPath
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function reset(): void {
  rmSync(root, { recursive: true, force: true })
  mkdirSync(root, { recursive: true })
}

function fixture(files: string[]): void {
  for (const name of files) writeFileSync(join(root, name), '')
}

function textOf(result: CallToolResult): string {
  const block = result.content[0]
  if (!block || block.type !== 'text') throw new Error('expected text content block')
  return block.text
}

function jsonOf(result: CallToolResult): Record<string, unknown> {
  return JSON.parse(textOf(result)) as Record<string, unknown>
}

async function rustCall(
  args: Record<string, unknown>,
  files: string[] = [],
): Promise<CallToolResult> {
  reset()
  fixture(files)
  if (!client) throw new Error('waw-tools binary not built')
  return client.call('sandbox::envd', args, { workspaceRoot: root })
}

describe.skipIf(!binary)('Rust sandbox::envd contract', () => {
  beforeEach(reset)

  it('reports a running container', async () => {
    const res = await rustCall({ action: 'status' })
    expect(res.isError).not.toBe(true)
    expect(jsonOf(res)).toEqual({
      action: 'status',
      container: 'envd',
      id: 'id123',
      state: 'running',
      status: 'Up 1 minute',
      image: 'envd-debug',
      running: true,
      exists: true,
    })
  })

  it('reports a missing container', async () => {
    const res = await rustCall({ action: 'status' }, ['no-container'])
    expect(res.isError).not.toBe(true)
    expect(jsonOf(res)).toEqual({
      action: 'status',
      container: 'envd',
      running: false,
      exists: false,
    })
  })

  it('starts an existing container', async () => {
    const res = await rustCall({ action: 'start' })
    expect(res.isError).not.toBe(true)
    expect(jsonOf(res)).toEqual({
      action: 'start',
      container: 'envd',
      created: false,
      started: true,
    })
  })

  it('creates a container when absent', async () => {
    const res = await rustCall({ action: 'start' }, ['no-container'])
    expect(res.isError).not.toBe(true)
    expect(jsonOf(res)).toEqual({
      action: 'start',
      container: 'envd',
      created: true,
      started: true,
    })
  })

  it('stops and restarts an existing container', async () => {
    const stop = await rustCall({ action: 'stop' })
    expect(stop.isError).not.toBe(true)
    expect(jsonOf(stop)).toEqual({
      action: 'stop',
      container: 'envd',
      stopped: true,
    })

    const restart = await rustCall({ action: 'restart' })
    expect(restart.isError).not.toBe(true)
    expect(jsonOf(restart)).toEqual({
      action: 'restart',
      container: 'envd',
      restarted: true,
    })
  })

  it('tails logs with joined stdout and stderr', async () => {
    const res = await rustCall({ action: 'logs', tail: 2 })
    expect(res.isError).not.toBe(true)
    expect(jsonOf(res)).toEqual({
      action: 'logs',
      container: 'envd',
      tail: 2,
      logs: 'line1\nerr1',
    })
  })

  it('reports docker failure, missing container errors and bad actions', async () => {
    const dockerDown = await rustCall({ action: 'status' }, ['fail-docker'])
    expect(dockerDown.isError).toBe(true)
    expect(String(jsonOf(dockerDown).error)).toContain('docker daemon down')

    const missingStop = await rustCall({ action: 'stop' }, ['no-container'])
    expect(missingStop.isError).toBe(true)
    expect(jsonOf(missingStop)).toEqual({ error: 'container not found: envd' })

    const badAction = await rustCall({ action: 'nope' })
    expect(badAction.isError).toBe(true)
    expect(textOf(badAction)).toContain('action 必须为')
  })
})
