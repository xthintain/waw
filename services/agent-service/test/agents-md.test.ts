import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildAgentsMdReminderForWorkspace,
  formatAgentsMdReminder,
  loadAgentsMdFiles,
  neutralizeReminderTags,
} from '../src/agents/agents-md'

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

  it('无文件返回 null', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-agents-empty-'))
    expect(buildAgentsMdReminderForWorkspace(dir)).toBeNull()
    expect(formatAgentsMdReminder([])).toBeNull()
  })
})
