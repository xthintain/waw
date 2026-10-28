import { describe, expect, it } from 'vitest'
import { initialState, reducer } from './store'

describe('settings dialog section', () => {
  it('opens on the section a slash command named', () => {
    const state = reducer(initialState(), {
      type: 'dialog',
      dialog: 'settings',
      section: '工作流',
    })
    expect(state.dialog).toBe('settings')
    expect(state.settingsSection).toBe('工作流')
  })

  it('resets to 通用 when the command did not name one', () => {
    const opened = reducer(initialState(), {
      type: 'dialog',
      dialog: 'settings',
      section: '插件',
    })
    const again = reducer(opened, { type: 'dialog', dialog: 'settings' })
    expect(again.settingsSection).toBe('通用')
  })

  it('leaves the section alone when another dialog opens', () => {
    const opened = reducer(initialState(), {
      type: 'dialog',
      dialog: 'settings',
      section: '工作流',
    })
    const model = reducer(opened, { type: 'dialog', dialog: 'model' })
    expect(model.settingsSection).toBe('工作流')
  })
})
