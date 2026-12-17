import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { ToolRegistry } from '../../tool-registry.js'
import type { CallToolResult, ToolContext } from '../../types.js'
import { registerDesktopBrowserUiLlmTools } from './browser-ui-llm.js'

/** Write a silent fake CLI (Windows uses .cmd/.ps1/.mjs, never an extensionless script). */
function writeFakeCommand(dir: string, name: string): string {
  const echoNode = [
    "let data = ''",
    "process.stdin.setEncoding('utf8')",
    "process.stdin.on('data', (chunk) => { data += chunk })",
    "process.stdin.on('end', () => { process.stdout.write('STDIN_BEGIN\\n' + data + '\\nSTDIN_END\\n') })",
  ].join('\n')
  if (process.platform !== 'win32') {
    const path = join(dir, name)
    writeFileSync(path, '#!/bin/sh\ncat\n', 'utf8')
    chmodSync(path, 0o755)
    return path
  }
  writeFileSync(join(dir, `${name}.mjs`), echoNode, 'utf8')
  const nodePath = process.execPath.replace(/%/g, '%%')
  writeFileSync(
    join(dir, `${name}.cmd`),
    `@echo off\r\n"${nodePath}" "%~dp0${name}.mjs" %*\r\n`,
    'utf8',
  )
  const quotedNode = nodePath.replace(/'/g, "''")
  writeFileSync(
    join(dir, `${name}.ps1`),
    `& '${quotedNode}' (Join-Path $PSScriptRoot '${name}.mjs') @args\nexit $LASTEXITCODE\n`,
    'utf8',
  )
  return join(dir, `${name}.cmd`)
}

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

function json(res: CallToolResult): Record<string, unknown> {
  return JSON.parse(text(res)) as Record<string, unknown>
}

let workspace: string
let binDir: string
let registry: ToolRegistry
const originalCommand = process.env.BROWSER_USE_COMMAND

const ctx: ToolContext = {
  requestId: 'browser-tool-test',
  signal: new AbortController().signal,
  workspaceRoot: '',
}

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'waw-browser-ws-'))
  binDir = mkdtempSync(join(tmpdir(), 'waw-browser-bin-'))
  const ports = {
    rootFor: () => workspace,
    config: { llm: { model: 'test-model' } },
    models: { list: () => [] },
  } as unknown as DesktopToolPorts
  registry = new ToolRegistry()
  registerDesktopBrowserUiLlmTools(registry, ports)
  ctx.workspaceRoot = workspace
})

afterEach(() => {
  if (originalCommand === undefined) delete process.env.BROWSER_USE_COMMAND
  else process.env.BROWSER_USE_COMMAND = originalCommand
  rmSync(workspace, { recursive: true, force: true })
  rmSync(binDir, { recursive: true, force: true })
})

describe('browser_use script transport', () => {
  it('feeds the script through a temp file so delimiter payloads stay data', async () => {
    process.env.BROWSER_USE_COMMAND = writeFakeCommand(binDir, 'fake-browser')
    const payload = [
      "print('hello')",
      'PY',
      'echo PWNED_POSIX',
      "'@",
      'Write-Output PWNED_WIN',
    ].join('\n')
    const before = new Set(
      readdirSync(tmpdir()).filter((name) => name.startsWith('waw-browser-use-')),
    )

    const res = await registry.get('browser_use')!.handler({ script: payload }, ctx)
    expect(res.isError, text(res)).toBeFalsy()
    const body = json(res)
    expect(body.exitCode).toBe(0)
    const stdout = String(body.stdout)
    expect(stdout).toContain("print('hello')")
    expect(stdout).toContain('PY')
    expect(stdout).toContain("'@")
    expect(stdout).toContain('echo PWNED_POSIX')
    expect(stdout).toContain('Write-Output PWNED_WIN')
    const lines = stdout.split(/\r?\n/).map((line) => line.trim())
    expect(lines).not.toContain('PWNED_POSIX')
    expect(lines).not.toContain('PWNED_WIN')

    const after = readdirSync(tmpdir()).filter((name) => name.startsWith('waw-browser-use-'))
    expect(after.filter((name) => !before.has(name))).toEqual([])
  }, 20_000)

  it('rejects an oversized script before spawning a shell', async () => {
    process.env.BROWSER_USE_COMMAND = 'definitely-not-a-command'
    const res = await registry.get('browser_use')!.handler({ script: 'x'.repeat(100_001) }, ctx)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('script too large')
  })

  it('includes the optional url prelude in the transported script', async () => {
    process.env.BROWSER_USE_COMMAND = writeFakeCommand(binDir, 'fake-browser')
    const res = await registry
      .get('browser_use')!
      .handler({ script: 'page_info()', url: 'https://example.com/' }, ctx)
    expect(res.isError, text(res)).toBeFalsy()
    const stdout = String(json(res).stdout)
    expect(stdout).toContain('new_tab("https://example.com/")')
    expect(stdout).toContain('wait_for_load()')
    expect(stdout).toContain('page_info()')
  }, 20_000)
})
