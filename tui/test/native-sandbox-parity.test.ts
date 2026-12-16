// Cross-language parity for sandbox::envd. A fake docker CLI keeps the test
// offline and records only what the handler does with its output.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { registerDesktopSandboxTools } from '../src/agent/tools/desktop/sandbox.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { writeFakeBin } from './fake-bin.js'

const binary = resolveWawToolsBinary()
const base = mkdtempSync(join(tmpdir(), 'waw-sandbox-parity-'))
const binDir = join(base, 'bin')
const tsRoot = join(base, 'ts')
const rustRoot = join(base, 'rust')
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
  for (const dir of [tsRoot, rustRoot]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
}

function fixture(files: string[]): void {
  for (const dir of [tsRoot, rustRoot]) {
    for (const name of files) writeFileSync(join(dir, name), '')
  }
}

function registry(): ToolRegistry {
  const result = new ToolRegistry()
  registerDesktopSandboxTools(result, tsRoot)
  return result
}

function context(): ToolContext {
  return {
    requestId: 'sandbox-parity',
    signal: new AbortController().signal,
    workspaceRoot: tsRoot,
  }
}

function comparable(result: CallToolResult, root: string): unknown {
  const content = result.content.map((block) =>
    block.type === 'text' ? { ...block, text: block.text.replaceAll(root, '<root>') } : block,
  )
  return { content, isError: result.isError === true }
}

async function expectParity(
  args: Record<string, unknown>,
  files: string[] = [],
): Promise<CallToolResult> {
  reset()
  fixture(files)
  const handler = registry().get('sandbox::envd')?.handler
  if (!handler) throw new Error('missing sandbox::envd')
  if (!client) throw new Error('waw-tools binary not built')
  const ts = await handler(args, context())
  const rust = await client.call('sandbox::envd', args, { workspaceRoot: rustRoot })
  expect(comparable(rust, rustRoot)).toEqual(comparable(ts, tsRoot))
  return ts
}

describe.skipIf(!binary)('sandbox::envd parity', () => {
  beforeEach(reset)

  it('reports a running container', async () => {
    const result = await expectParity({ action: 'status' })
    expect(result.isError).not.toBe(true)
    expect(JSON.stringify(result.content)).toContain('id123')
  })

  it('reports a missing container', async () => {
    await expectParity({ action: 'status' }, ['no-container'])
  })

  it('starts an existing container', async () => {
    await expectParity({ action: 'start' })
  })

  it('creates a container when absent', async () => {
    await expectParity({ action: 'start' }, ['no-container'])
  })

  it('stops and restarts', async () => {
    await expectParity({ action: 'stop' })
    await expectParity({ action: 'restart' })
  })

  it('tails logs with the same joined output and number', async () => {
    await expectParity({ action: 'logs', tail: 2 })
  })

  it('reports docker failure and rejects bad actions', async () => {
    await expectParity({ action: 'status' }, ['fail-docker'])
    await expectParity({ action: 'nope' })
  })
})
