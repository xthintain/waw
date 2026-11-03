import { describe, expect, it } from 'vitest'
import { parseSkillFrontmatterText } from '../src/business/plugin-hub/skill-meta'

describe('skill-meta frontmatter', () => {
  it('解析普通与带引号的字段', () => {
    expect(
      parseSkillFrontmatterText('---\nname: pdf\ndescription: "Work with PDFs"\n---\n# x'),
    ).toEqual({ name: 'pdf', description: 'Work with PDFs' })
  })

  it('解析折叠块（>）与字面块（|）', () => {
    expect(
      parseSkillFrontmatterText(
        '---\nname: docx\ndescription: >\n  Use this skill when\n  the user wants Word docs.\n---\n',
      ),
    ).toEqual({ name: 'docx', description: 'Use this skill when the user wants Word docs.' })
    expect(
      parseSkillFrontmatterText('---\nname: x\ndescription: |-\n  line one\n  line two\n---\n'),
    ).toEqual({ name: 'x', description: 'line one\nline two' })
  })

  it('没有 frontmatter 返回 null', () => {
    expect(parseSkillFrontmatterText('# just markdown')).toBeNull()
  })
})
