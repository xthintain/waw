/**
 * Runtime checks for a packed bundle.
 *
 * `bootProbe` starts the compiled host with a given Node binary and waits for
 * `/health`. `relocationSmoke` runs the same probe from a copy of the tree in a
 * different directory — that is what proves the installer payload does not
 * depend on absolute paths.
 */
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PROBE_TIMEOUT_MS = 25_000

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/** All runtime imports must resolve from the bundle's own `node_modules`. */
export function importCheck(nodeBin, bundle) {
  const script = [
    "await import('@waw/llm-compat')",
    "await import('@waw/plan-core')",
    "await import('@waw/shared-types')",
    "await import('ink')",
    "await import('web-tree-sitter')",
    "await import('@modelcontextprotocol/sdk/types.js')",
  ].join('; ')
  execFileSync(nodeBin, ['--input-type=module', '-e', script], {
    cwd: bundle,
    stdio: 'pipe',
    timeout: 120_000,
  })
}

/** Start the host and require a ready `/health`; kills it afterwards. */
export async function bootProbe({ nodeBin, bundle, configDir }) {
  const port = await freePort()
  const env = { ...process.env, TUI_CONFIG_DIR: configDir, WAW_TUI_HOST_PORT: String(port) }
  delete env.NODE_OPTIONS
  const child = spawn(nodeBin, ['dist/host/http-host-entry.js'], {
    cwd: bundle,
    stdio: ['ignore', 'ignore', 'pipe'],
    env,
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const deadline = Date.now() + PROBE_TIMEOUT_MS
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`host exited before listening (${child.exitCode}):\n${stderr}`)
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`)
        const body = await response.json()
        if (body?.ok === true && body?.ready === true && body?.service === 'tui-host') {
          return body
        }
      } catch {
        /* not listening yet */
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    throw new Error(`host did not answer /health on :${port} within 25s:\n${stderr}`)
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve()
      }, 3_000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

/**
 * Copy `bundle` to another directory, then boot the copy with the Node binary
 * that travelled with it. Fails when the tree still has absolute anchors.
 */
export async function relocationSmoke({ bundle, nodeRelPath }) {
  const root = mkdtempSync(join(tmpdir(), 'waw-host-move-'))
  const copy = join(root, 'host')
  const configDir = join(root, 'config')
  try {
    cpSync(bundle, copy, { recursive: true, dereference: true })
    return await bootProbe({ nodeBin: join(copy, nodeRelPath), bundle: copy, configDir })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
