import { describe, expect, it } from 'vitest'
import {
  canPolishSkill,
  editedSkillCount,
  filterSkillRows,
  isSkillVisible,
  overSkillByteLimit,
  skillBadges,
  skillByteLength,
  skillDraftDirty,
  SKILL_FILE_MAX_BYTES,
  type SkillRowLike,
} from './skill-editor'

const DOC = '---\nname: demo\ndescription: d\n---\n\n# Demo\n\nBody.\n'

function row(over: Partial<SkillRowLike> = {}): SkillRowLike {
  return { id: 'demo', name: 'Demo', description: 'desc', ...over }
}

describe('filterSkillRows', () => {
  it('matches id, name and description, case-insensitively', () => {
    const rows = [
      row({ id: 'waw-tools', name: 'WAW Tools' }),
      row({ id: 'waw-plan', name: 'Plan', description: 'framing a task' }),
      row({ id: 'spec-plan', name: 'Spec' }),
    ]
    expect(filterSkillRows(rows, 'tools').map((r) => r.id)).toEqual(['waw-tools'])
    expect(filterSkillRows(rows, 'FRAMING').map((r) => r.id)).toEqual(['waw-plan'])
    expect(filterSkillRows(rows, 'plan').map((r) => r.id)).toEqual(['waw-plan', 'spec-plan'])
  })

  it('returns every row for a blank query', () => {
    expect(filterSkillRows([row(), row({ id: 'b' })], '  ')).toHaveLength(2)
  })
})

describe('editedSkillCount', () => {
  it('counts overrides only', () => {
    expect(editedSkillCount([row({ edited: true }), row(), row({ edited: true })])).toBe(2)
  })
})

describe('skillDraftDirty', () => {
  it('is false for the same document, including CRLF and trailing spaces', () => {
    expect(skillDraftDirty(DOC, DOC)).toBe(false)
    expect(skillDraftDirty(DOC.replace(/\n/g, '\r\n'), DOC)).toBe(false)
    expect(skillDraftDirty(`${DOC}  \n`, DOC)).toBe(false)
  })

  it('is true for a changed body or frontmatter', () => {
    expect(skillDraftDirty(DOC.replace('Body.', 'New body.'), DOC)).toBe(true)
    expect(skillDraftDirty(DOC.replace('description: d', 'description: e'), DOC)).toBe(true)
  })
})

describe('canPolishSkill', () => {
  it('needs a body, not just frontmatter', () => {
    expect(canPolishSkill(DOC)).toBe(true)
    expect(canPolishSkill('---\nname: demo\n---\n')).toBe(false)
  })

  it('refuses a body over the host ceiling', () => {
    expect(canPolishSkill(`---\nname: demo\n---\n${'x'.repeat(48_001)}`)).toBe(false)
  })
})

describe('isSkillVisible', () => {
  it('treats "nothing selected" as visible and checks ids otherwise', () => {
    expect(isSkillVisible(null, [])).toBe(true)
    expect(isSkillVisible('demo', [row()])).toBe(true)
    expect(isSkillVisible('gone', [row()])).toBe(false)
  })
})

describe('byte accounting', () => {
  it('counts UTF-8 bytes, not characters', () => {
    expect(skillByteLength('abc')).toBe(3)
    expect(skillByteLength('中文')).toBe(6)
  })

  it('flags a draft over the file ceiling', () => {
    expect(overSkillByteLimit(SKILL_FILE_MAX_BYTES)).toBe(false)
    expect(overSkillByteLimit(SKILL_FILE_MAX_BYTES + 1)).toBe(true)
  })
})

describe('skillBadges', () => {
  it('lists the row state in a stable order', () => {
    expect(
      skillBadges(row({ edited: true, enabled: false, baseChanged: true, metaWarning: true })),
    ).toEqual(['edited', 'disabled', 'baseChanged', 'metaWarning'])
    expect(skillBadges(row({ enabled: true }))).toEqual([])
  })
})
