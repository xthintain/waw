import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createApplyPatchHandler,
  registerApplyPatchTool,
} from '../src/business/tools/apply-patch.tool'
import { ToolRegistry } from '../src/business/tools/tool-registry'

function settings(root: string): { peekWorkspaceRoot: () => string } {
  return { peekWorkspaceRoot: () => root }
}

function baseCtx() {
  return { requestId: 'req-apply-patch', signal: new AbortController().signal }
}

describe('cmd::apply_patch', () => {
  it('属于 cmd 族并注册到内置 Hub', () => {
    const registry = new ToolRegistry()
    registerApplyPatchTool(registry, settings('/tmp'))
    const def = registry.get('cmd::apply_patch')?.definition
    expect(def?.category).toBe('cmd')
    expect(def?.source).toBe('builtin')
  })

  it('通过工作区 bin/apply_patch 应用 unified diff', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-apply-patch-'))
    mkdirSync(join(root, 'bin'))
    const script = join(root, 'bin', 'apply_patch')
    writeFileSync(script, '#!/usr/bin/env bash\nset -euo pipefail\ngit apply -\n')
    chmodSync(script, 0o755)
    writeFileSync(join(root, 'note.txt'), 'before\n')

    const patch = ['--- a/note.txt', '+++ b/note.txt', '@@ -1 +1 @@', '-before', '+after', ''].join(
      '\n',
    )
    const handler = createApplyPatchHandler(settings(root))
    const result = await handler({ patch }, baseCtx())

    expect(result.isError).toBeUndefined()
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('after\n')
  })

  it('拒绝空补丁、远端目标和超大补丁', async () => {
    const handler = createApplyPatchHandler(settings('/tmp'))
    expect((await handler({}, baseCtx())).isError).toBe(true)
    expect(
      (await handler({ patch: '--- a/x\n+++ b/x\n' }, { ...baseCtx(), remoteTargetId: 'remote-1' }))
        .isError,
    ).toBe(true)
    expect((await handler({ patch: 'x'.repeat(2 * 1024 * 1024 + 1) }, baseCtx())).isError).toBe(
      true,
    )
  })
})
