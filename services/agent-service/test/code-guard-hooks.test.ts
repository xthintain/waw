import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  appendHookResult,
  applyHookReports,
  CODE_GUARD_HOOKS,
  countCodeLines,
  extractShellWriteTarget,
  extractWrittenPath,
  hookBlock,
  HOOK_LINE_COUNT_GUARD_ID,
  HOOK_SYNTAX_GUARD_ID,
  isCodeEditCall,
  runCodeGuardHooks,
} from '../src/business/hooks/code-guard-hooks'
import type { ToolContext } from '../src/business/tools/surface/tool-registry'

function makeCtx(root: string): ToolContext {
  return {
    requestId: 'r-hook',
    signal: new AbortController().signal,
    writableRoots: [root],
  }
}

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'waw-hooks-'))
}

describe('hook 触发判定 isCodeEditCall', () => {
  it('编辑类工具名直接命中（apply_patch/edit 无条件；fs::write_file 需代码扩展名）', () => {
    expect(isCodeEditCall('cmd::apply_patch', {})).toBe(true)
    expect(isCodeEditCall('edit', {})).toBe(true)
    expect(isCodeEditCall('multi_edit', {})).toBe(true)
    expect(isCodeEditCall('fs::write_file', { path: 'a.ts' })).toBe(true)
    expect(isCodeEditCall('fs::write_file', { path: 'README.md' })).toBe(false)
    expect(isCodeEditCall('fs::write_file', {})).toBe(false)
  })

  it('shell 写入命令命中，普通 shell 不命中', () => {
    expect(isCodeEditCall('shell::exec', { command: 'cat > src/a.ts <<EOF\ncode\nEOF' })).toBe(true)
    expect(isCodeEditCall('shell::exec', { command: 'echo x > a.py' })).toBe(true)
    expect(isCodeEditCall('shell::exec', { command: 'ls -la' })).toBe(false)
    expect(isCodeEditCall('shell::exec', { command: 'pnpm test' })).toBe(false)
    // shell 写入非代码文件（README/日志/配置）不触发
    expect(isCodeEditCall('shell::exec', { command: 'echo done > README.md' })).toBe(false)
    expect(isCodeEditCall('shell::exec', { command: 'echo x > a.log' })).toBe(false)
    expect(isCodeEditCall('shell::exec', { command: 'echo x > .env' })).toBe(false)
  })

  it('其他工具不触发', () => {
    expect(isCodeEditCall('web::search', {})).toBe(false)
    expect(isCodeEditCall('misc::calc', {})).toBe(false)
  })
})

describe('extractShellWriteTarget / extractWrittenPath 路径解析', () => {
  it('fs::write_file 取 path 参数', () => {
    expect(extractWrittenPath('fs::write_file', { path: 'src/a.ts' }, '/root')).toBe('src/a.ts')
  })

  it('cmd::apply_patch 从 +++ 行提取', () => {
    const patch = '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new'
    expect(extractWrittenPath('cmd::apply_patch', { patch }, '/root')).toBe('src/a.ts')
  })

  it('cmd::apply_patch 从 *** Update File 行提取', () => {
    const patch = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** End Patch'
    expect(extractWrittenPath('cmd::apply_patch', { patch }, '/root')).toBe('src/a.ts')
  })

  it('shell::exec cat/echo 提取文件', () => {
    expect(
      extractWrittenPath('shell::exec', { command: 'cat > src/a.ts <<EOF\nx\nEOF' }, '/root'),
    ).toBe('src/a.ts')
    expect(extractWrittenPath('shell::exec', { command: 'echo x > b.py' }, '/root')).toBe('b.py')
  })

  it('shell 引号感知：引号内的 > 不干扰，重定向目标正确提取', () => {
    expect(extractShellWriteTarget('echo "a > b" > out.ts')).toBe('out.ts')
    expect(extractShellWriteTarget("printf 'x; y' > 'my file.go'")).toBe('my file.go')
  })

  it('shell 无重定向 / 纯读命令返回 null', () => {
    expect(extractShellWriteTarget('cat src/a.ts')).toBeNull()
    expect(extractShellWriteTarget('ls -la')).toBeNull()
    expect(extractShellWriteTarget('grep foo bar.ts')).toBeNull()
  })
})

describe('countCodeLines 行数统计', () => {
  it('统计多行文件', () => {
    const dir = tmpDir()
    const f = join(dir, 'a.ts')
    writeFileSync(f, 'line1\nline2\nline3\n')
    expect(countCodeLines(f)).toBe(4)
    rmSync(dir, { recursive: true, force: true })
  })

  it('不存在的文件返回 null', () => {
    expect(countCodeLines('/no/such/file.ts')).toBeNull()
  })
})

describe('runCodeGuardHooks 仅问题注入上下文，报告始终产出', () => {
  it('通过时两个 hook 都有 UI 报告，但不写入 hookBlock', async () => {
    const dir = tmpDir()
    const file = join(dir, 'ok.ts')
    writeFileSync(file, 'const x: number = 1;\n')
    const ctx = makeCtx(dir)
    const reports = await runCodeGuardHooks('fs::write_file', { path: file }, ctx)
    expect(reports).toHaveLength(2)
    expect(reports.map((r) => r.pluginId)).toEqual([HOOK_SYNTAX_GUARD_ID, HOOK_LINE_COUNT_GUARD_ID])
    expect(reports.every((r) => r.inject === false)).toBe(true)
    expect(reports[0]?.status).toBe('pass')
    expect(reports[1]?.status).toBe('pass')
    expect(reports[1]?.summary).toMatch(/行/)
    const applied = applyHookReports({ content: [{ type: 'text', text: 'done' }] }, reports)
    expect(applied.hooks).toEqual(reports)
    const text = applied.content[0]?.type === 'text' ? applied.content[0].text : ''
    expect(text).toBe('done')
    expect(text).not.toContain('=== hook:')
    rmSync(dir, { recursive: true, force: true })
  })

  it('语法错误时仅 syntax-guard 注入，line-count 仍展示且不注入', async () => {
    const dir = tmpDir()
    const file = join(dir, 'bad.ts')
    writeFileSync(file, 'const x: number = ;\n')
    const ctx = makeCtx(dir)
    const reports = await runCodeGuardHooks('fs::write_file', { path: file }, ctx)
    const syntax = reports.find((r) => r.pluginId === HOOK_SYNTAX_GUARD_ID)
    const lines = reports.find((r) => r.pluginId === HOOK_LINE_COUNT_GUARD_ID)
    expect(syntax?.inject).toBe(true)
    expect(syntax?.status).toBe('fail')
    expect(syntax?.detail).toMatch(/syntax-guard: 发现语法错误/)
    expect(syntax?.detail).toMatch(/请修复语法错误后继续/)
    expect(lines?.inject).toBe(false)
    expect(lines?.status).toBe('pass')
    const applied = applyHookReports({ content: [{ type: 'text', text: 'done' }] }, reports)
    const text = applied.content[0]?.type === 'text' ? applied.content[0].text : ''
    expect(text).toContain('=== hook:syntax-guard ===')
    expect(text).not.toContain('=== hook:line-count-guard ===')
    rmSync(dir, { recursive: true, force: true })
  })

  it('超过 1000 行时仅 line-count-guard 注入', async () => {
    const dir = tmpDir()
    const file = join(dir, 'big.ts')
    const src = Array.from({ length: 1001 }, (_, i) => `const v${i} = ${i};`).join('\n')
    writeFileSync(file, src)
    const ctx = makeCtx(dir)
    const reports = await runCodeGuardHooks('fs::write_file', { path: file }, ctx)
    const syntax = reports.find((r) => r.pluginId === HOOK_SYNTAX_GUARD_ID)
    const lines = reports.find((r) => r.pluginId === HOOK_LINE_COUNT_GUARD_ID)
    expect(syntax?.inject).toBe(false)
    expect(lines?.inject).toBe(true)
    expect(lines?.status).toBe('fail')
    expect(lines?.detail).toMatch(/line-count-guard: 超限/)
    expect(lines?.detail).toMatch(/请拆分该文件/)
    const applied = applyHookReports({ content: [{ type: 'text', text: 'done' }] }, reports)
    const text = applied.content[0]?.type === 'text' ? applied.content[0].text : ''
    expect(text).toContain('=== hook:line-count-guard ===')
    expect(text).not.toContain('=== hook:syntax-guard ===')
    rmSync(dir, { recursive: true, force: true })
  })

  it('绝对路径落在根外时不误判为命中（skip）', async () => {
    const rootDir = tmpDir()
    const outside = tmpDir()
    const file = join(outside, 'x.ts')
    writeFileSync(file, 'const x: number = 1;\n')
    const reports = await runCodeGuardHooks('fs::write_file', { path: file }, makeCtx(rootDir))
    expect(reports).toHaveLength(2)
    expect(reports.every((r) => r.status === 'skip')).toBe(true)
    rmSync(rootDir, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  it.skipIf(process.platform !== 'win32')('win32 绝对路径大小写不同仍视为根内', async () => {
    // win32 文件系统大小写不敏感；根内判定不能按字符比较 root + '/' 前缀。
    const dir = tmpDir()
    const file = join(dir, 'ok.ts')
    writeFileSync(file, 'const x: number = 1;\n')
    const reports = await runCodeGuardHooks(
      'fs::write_file',
      { path: file.toUpperCase() },
      makeCtx(dir),
    )
    expect(reports[0]?.status).toBe('pass')
    rmSync(dir, { recursive: true, force: true })
  })

  it('非代码工具不触发', async () => {
    const dir = tmpDir()
    const ctx = makeCtx(dir)
    const reports = await runCodeGuardHooks('misc::calc', { a: 1, op: 'add', b: 2 }, ctx)
    expect(reports).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('hookBlock 分隔标记', () => {
  it('内置 id 已带 hook: 前缀时不再重复', () => {
    const block = hookBlock(HOOK_SYNTAX_GUARD_ID, 'body')
    expect(block).toContain('=== hook:syntax-guard ===')
    expect(block).toContain('=== end hook:syntax-guard ===')
    expect(block).not.toContain('hook:hook:')
    expect(hookBlock('line-count-guard', 'body')).toContain('=== hook:line-count-guard ===')
  })
})

describe('appendHookResult 合并', () => {
  it('追加到文本块末尾', () => {
    const out = appendHookResult(
      { content: [{ type: 'text', text: 'done' }] },
      hookBlock('hook:x', 'body'),
    )
    expect(out.content[0]).toMatchObject({ type: 'text' })
    if (out.content[0].type === 'text') {
      expect(out.content[0].text).toBe(`done\n${hookBlock('hook:x', 'body')}`)
    }
  })

  it('无文本块时新建文本块', () => {
    const out = appendHookResult({ content: [{ type: 'json', json: { ok: true } }] }, 'x')
    expect(out.content.some((c) => c.type === 'text' && c.text === 'x')).toBe(true)
  })

  it('空追加返回原结果', () => {
    const r = { content: [{ type: 'text', text: 'a' }] }
    expect(appendHookResult(r, '')).toBe(r)
  })
})

describe('CODE_GUARD_HOOKS 插件元数据', () => {
  it('两个内置 hook 插件 id 与名称对齐', () => {
    const ids = CODE_GUARD_HOOKS.map((h) => h.pluginId)
    expect(ids).toEqual([HOOK_SYNTAX_GUARD_ID, HOOK_LINE_COUNT_GUARD_ID])
  })
})

describe('内置 hook 插件条目（PluginHubService.list）', () => {
  it('list 包含两个 hook 内置插件，toolCount=0、readonly、无工具', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { PluginHubService } = await import('../src/business/plugin-hub/plugin-hub.service')
    const { ToolRegistry } = await import('../src/business/tools/surface/tool-registry')
    const dir = mkdtempSync(join(tmpdir(), 'waw-hub-list-'))
    process.env.PLUGIN_HUB_STORE_PATH = join(dir, 'hub.json')
    process.env.PLUGIN_INSTALL_ROOT = join(dir, 'plugins')
    process.env.PLUGIN_SLOT_STORE_PATH = join(dir, 'slots.json')
    try {
      const registry = new ToolRegistry()
      const hub = new PluginHubService(registry)
      await hub.bootstrap([])
      const entries = hub.list()
      const hooks = entries.filter((e) => e.kind === 'hook')
      expect(hooks).toHaveLength(2)
      const ids = hooks.map((h) => h.id).sort()
      expect(ids).toEqual([HOOK_LINE_COUNT_GUARD_ID, HOOK_SYNTAX_GUARD_ID])
      for (const h of hooks) {
        expect(h.toolCount).toBe(0)
        expect(h.tools).toEqual([])
        expect(h.readonly).toBe(true)
        expect(h.loaded).toBe(true)
        expect(h.statusMessage).toMatch(/始终启用/)
      }
    } finally {
      const { rmSync } = await import('node:fs')
      rmSync(dir, { recursive: true, force: true })
      delete process.env.PLUGIN_HUB_STORE_PATH
      delete process.env.PLUGIN_INSTALL_ROOT
      delete process.env.PLUGIN_SLOT_STORE_PATH
      process.env.PLUGIN_SLOT_REFRESH_MS = '0'
      process.env.PLUGIN_LOAD_RETRY_MS = '0'
    }
  })
})
