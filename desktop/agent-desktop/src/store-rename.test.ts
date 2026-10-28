import { describe, expect, it } from 'vitest'
import { SESSIONS } from './fixtures'
import { initialState, reducer } from './store'

describe('rename', () => {
  it('renames a project in place', () => {
    const before = initialState()
    const after = reducer(before, { type: 'rename-project', id: 'demo', name: '重命名后' })
    expect(after.projects.find((project) => project.id === 'demo')?.name).toBe('重命名后')
  })

  it('renames only the targeted session', () => {
    const target = SESSIONS[0]
    const other = SESSIONS[1]
    const after = reducer(initialState(), {
      type: 'rename-session',
      id: target.id,
      title: '新的标题',
    })
    expect(after.sessions.find((session) => session.id === target.id)?.title).toBe('新的标题')
    expect(after.sessions.find((session) => session.id === other.id)?.title).toBe(other.title)
  })
})
