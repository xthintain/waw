import { describe, expect, it } from 'vitest'
import type { SlashCommandDef } from '../slash/types'
import { TUI_SLASH_COMMANDS } from '../slash/tui-commands'
import { helpGroups } from './help-groups'

function names(groups: ReturnType<typeof helpGroups>): string[] {
  return groups.flatMap((group) => group.commands.map((command) => command.name))
}

describe('helpGroups', () => {
  it('lists every command exactly once, quit included', () => {
    const listed = names(helpGroups())
    expect(new Set(listed).size).toBe(listed.length)
    expect([...listed].sort()).toEqual(
      [...TUI_SLASH_COMMANDS.map((command) => command.name), 'quit'].sort(),
    )
  })

  it('keeps the reading order: session, plan, work, config, help', () => {
    expect(helpGroups().map((group) => group.id)).toEqual([
      'session',
      'plan',
      'work',
      'config',
      'help',
    ])
  })

  it('does not add quit twice when the registry already has it', () => {
    const withQuit: SlashCommandDef = {
      name: 'quit',
      prefix: '/',
      description: '退出',
      usage: '/quit',
      category: 'builtin',
      implemented: true,
    }
    const listed = names(helpGroups([...TUI_SLASH_COMMANDS, withQuit]))
    expect(listed.filter((name) => name === 'quit')).toHaveLength(1)
  })

  it('puts a command the table does not know into 其他 instead of dropping it', () => {
    const extra: SlashCommandDef = {
      name: 'later',
      prefix: '/',
      description: '以后再说',
      usage: '/later',
      category: 'builtin',
      implemented: true,
    }
    const groups = helpGroups([...TUI_SLASH_COMMANDS, extra])
    const other = groups.find((group) => group.id === 'other')
    expect(other?.commands.map((command) => command.name)).toEqual(['later'])
  })
})
