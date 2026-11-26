import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildAgentsMdReminderForWorkspace,
  formatAgentsMdReminder,
  loadAgentsMdFiles,
  neutralizeReminderTags,
  pathDedupKey,
} from '../src/business/prompts/agents-md'

describe('agents-md', () => {
  it('neutralizeReminderTags 转义伪造标签', () => {
    expect(neutralizeReminderTags('x <system-reminder> y')).toBe('x &lt;system-reminder> y')
    expect(neutralizeReminderTags('</system_reminder>')).toBe('&lt;/system_reminder>')
  })

  it('loadAgentsMdFiles 读取工作区 AGENTS.md / CLAUDE.md', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-agents-md-'))
    writeFileSync(join(dir, 'AGENTS.md'), '# Root agents\nUse pnpm.')
    writeFileSync(join(dir, 'CLAUDE.md'), '# Claude rules')
    mkdirSync(join(dir, '.git')) // 当作 repo root

    const files = loadAgentsMdFiles(dir)
    expect(files.map((f) => f.fileName).sort()).toEqual(['AGENTS.md', 'CLAUDE.md'])
    expect(files.some((f) => f.content.includes('Use pnpm'))).toBe(true)
  })

  it('更深目录文件排在后面（冲突时更深优先）', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-agents-root-'))
    mkdirSync(join(root, '.git'))
    writeFileSync(join(root, 'AGENTS.md'), 'ROOT')
    const nested = join(root, 'pkg')
    mkdirSync(nested)
    writeFileSync(join(nested, 'AGENTS.md'), 'NESTED')

    const files = loadAgentsMdFiles(nested)
    expect(files).toHaveLength(2)
    expect(files[0]?.content).toBe('ROOT')
    expect(files[1]?.content).toBe('NESTED')
  })

  it('formatAgentsMdReminder 对齐 Grok project_instructions 外壳', () => {
    const text = formatAgentsMdReminder([
      { fileName: 'AGENTS.md', filePath: '/repo/AGENTS.md', content: 'Be careful.\n' },
    ])
    expect(text).toContain('<system-reminder>')
    expect(text).toContain('## From: /repo/AGENTS.md')
    expect(text).toContain('Be careful.')
    expect(text).toContain('deeper files take precedence')
    expect(text).toContain('</system-reminder>')
  })

  it('无文件返回 null（显式关闭全局回退）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-agents-empty-'))
    // 锚定仓库根：否则父链会一路走到用户家目录，捡到 ~/.claude/CLAUDE.md（平台相关假阳性）。
    mkdirSync(join(dir, '.git'))
    expect(buildAgentsMdReminderForWorkspace(dir, [])).toBeNull()
    expect(formatAgentsMdReminder([])).toBeNull()
  })

  it('项目（含父链）没有约定时回退到用户全局文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-agents-fallback-'))
    mkdirSync(join(dir, '.git'))
    const globalDir = mkdtempSync(join(tmpdir(), 'waw-global-'))
    const globalAgents = join(globalDir, 'AGENTS.md')
    const globalClaude = join(globalDir, 'CLAUDE.md')
    writeFileSync(globalAgents, 'global agents rules')
    writeFileSync(globalClaude, 'global claude rules')

    const files = loadAgentsMdFiles(dir, [globalAgents, globalClaude])
    expect(files.map((f) => f.content)).toEqual(['global agents rules', 'global claude rules'])
    expect(files.every((f) => f.global)).toBe(true)

    const text = formatAgentsMdReminder(files)
    expect(text).toContain('全局回退')
    expect(text).toContain('global agents rules')
  })

  it('去重键在 win32/darwin 折叠大小写，Linux 保留原样', () => {
    expect(pathDedupKey('/repo/CLAUDE.md', 'win32')).toBe(pathDedupKey('/repo/Claude.md', 'win32'))
    expect(pathDedupKey('/repo/CLAUDE.md', 'darwin')).toBe(
      pathDedupKey('/repo/Claude.md', 'darwin'),
    )
    expect(pathDedupKey('/repo/CLAUDE.md', 'linux')).not.toBe(
      pathDedupKey('/repo/Claude.md', 'linux'),
    )
  })

  // macOS(APFS) 大小写不敏感：CLAUDE.md / Claude.md 命中同一文件，不能重复注入。
  it.skipIf(process.platform !== 'darwin')('darwin：大小写不敏感文件系统上只注入一次', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-agents-case-'))
    mkdirSync(join(dir, '.git'))
    writeFileSync(join(dir, 'CLAUDE.md'), '# once')

    const files = loadAgentsMdFiles(dir, [])
    expect(files).toHaveLength(1)
    expect(files[0]?.content).toBe('# once')
  })

  it('项目已有约定时不混入全局文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-agents-own-'))
    mkdirSync(join(dir, '.git'))
    writeFileSync(join(dir, 'AGENTS.md'), 'project rules')
    const globalDir = mkdtempSync(join(tmpdir(), 'waw-global2-'))
    const globalAgents = join(globalDir, 'AGENTS.md')
    writeFileSync(globalAgents, 'global rules')

    const files = loadAgentsMdFiles(dir, [globalAgents])
    expect(files.map((f) => f.content)).toEqual(['project rules'])
    expect(files.some((f) => f.global)).toBe(false)
  })
})
