import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyPatchTool,
  createApplyPatchHandler,
  registerApplyPatchTool,
} from '../src/business/tools/host/apply-patch.tool'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'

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

  it('通过 git apply 应用 unified diff', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-apply-patch-'))
    writeFileSync(join(root, 'note.txt'), 'before\n')

    const patch = ['--- a/note.txt', '+++ b/note.txt', '@@ -1 +1 @@', '-before', '+after', ''].join(
      '\n',
    )
    const handler = createApplyPatchHandler(settings(root))
    const result = await handler({ patch }, baseCtx())

    expect(result.isError).toBeUndefined()
    // git apply 在 win32 会按 core.autocrlf 落 CRLF；断言内容而不锁定行尾。
    expect(readFileSync(join(root, 'note.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('after\n')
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

  it('把字面量 \\n 还原成换行后再 git apply', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-apply-patch-esc-'))
    writeFileSync(join(root, 'note.txt'), 'before\n')
    const patch = '--- a/note.txt\\n+++ b/note.txt\\n@@ -1 +1 @@\\n-before\\n+after\\n'
    const handler = createApplyPatchHandler(settings(root))
    const result = await handler({ patch, 'allow-empty': true }, baseCtx())
    expect(result.isError).toBeUndefined()
    expect(readFileSync(join(root, 'note.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('after\n')
  })

  it('应用 Codex *** Update File 补丁', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-apply-patch-codex-'))
    writeFileSync(join(root, 'note.txt'), 'before\n')
    const patch = [
      '*** Begin Patch',
      '*** Update File: note.txt',
      '@@ -1 +1 @@',
      '-before',
      '+after',
      '*** End Patch',
      '',
    ].join('\n')
    const handler = createApplyPatchHandler(settings(root))
    const result = await handler({ patch }, baseCtx())
    expect(result.isError).toBeUndefined()
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('after\n')
  })

  it('CRLF 工作副本：多行 hunk 按 LF 归一后匹配，并保留原行尾写回', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-apply-patch-crlf-'))
    writeFileSync(join(root, 'code.ts'), 'line one\r\nline two\r\nline three\r\n')
    const patch = [
      '*** Begin Patch',
      '*** Update File: code.ts',
      '@@',
      ' line one',
      '-line two',
      '+line TWO',
      ' line three',
      '*** End Patch',
      '',
    ].join('\n')
    const handler = createApplyPatchHandler(settings(root))
    const result = await handler({ patch }, baseCtx())
    expect(result.isError).toBeUndefined()
    expect(readFileSync(join(root, 'code.ts'), 'utf8')).toBe(
      'line one\r\nline TWO\r\nline three\r\n',
    )
  })

  it('混合行尾：LF 主体里一个 CRLF 不会把整文件改成 CRLF', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-apply-patch-mixed-'))
    writeFileSync(join(root, 'note.txt'), 'alpha\nbeta\r\ngamma\n')
    const patch = [
      '*** Begin Patch',
      '*** Update File: note.txt',
      '@@',
      ' beta',
      '-gamma',
      '+GAMMA',
      '*** End Patch',
      '',
    ].join('\n')
    const result = await createApplyPatchHandler(settings(root))({ patch }, baseCtx())
    expect(result.isError).toBeUndefined()
    const out = readFileSync(join(root, 'note.txt'), 'utf8')
    // 主导行尾是 LF：写回仍为 LF 主体，不能出现整文件 CRLF。
    expect(out).toBe('alpha\nbeta\nGAMMA\n')
    expect(out).not.toContain('\r\n')
  })

  it('纯 CRLF 文件仍保留 CRLF（不受主导行尾判定影响）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-apply-patch-allcrlf-'))
    writeFileSync(join(root, 'note.txt'), 'alpha\r\nbeta\r\ngamma\r\n')
    const patch = [
      '*** Begin Patch',
      '*** Update File: note.txt',
      '@@',
      ' beta',
      '-gamma',
      '+GAMMA',
      '*** End Patch',
      '',
    ].join('\n')
    const result = await createApplyPatchHandler(settings(root))({ patch }, baseCtx())
    expect(result.isError).toBeUndefined()
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('alpha\r\nbeta\r\nGAMMA\r\n')
  })

  it('Codex 补丁拒绝越出工作区的路径', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-apply-patch-escape-'))
    const patch = [
      '*** Begin Patch',
      '*** Update File: ../outside.txt',
      '@@',
      '-x',
      '+y',
      '*** End Patch',
      '',
    ].join('\n')
    const handler = createApplyPatchHandler(settings(root))
    const result = await handler({ patch }, baseCtx())
    expect(result.isError).toBe(true)
    expect(result.content[0] && 'text' in result.content[0] ? result.content[0].text : '').toMatch(
      /escapes workspace/,
    )
  })

  it('schema 只有 patch，usage 禁止 --allow-empty', () => {
    const keys = Object.keys(applyPatchTool.inputSchema.properties ?? {})
    expect(keys).toEqual(['patch'])
    expect(applyPatchTool.usage).toMatch(/没有 --allow-empty/)
    expect(applyPatchTool.description).toMatch(/没有 --allow-empty/)
  })
})
