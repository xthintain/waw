// 斜杠命令解析测试：/new /resume /clear /help /tools /未知 /非命令。
import { describe, expect, it } from 'vitest'
import {
  HELP_TEXT,
  matchSlashCommands,
  parseCommand,
  SLASH_COMMANDS,
  slashCycle,
  slashHintLine,
} from '../src/state/commands.js'
import { COLOR } from '../src/theme.js'

describe('parseCommand', () => {
  it('非 / 开头返回 null（普通消息）', () => {
    expect(parseCommand('你好')).toBeNull()
    expect(parseCommand('/')).toBeTruthy() // 仅斜杠也按命令处理
  })

  it('/help 与大写 /HELP 均命中', () => {
    expect(parseCommand('/help')).toEqual({ type: 'help' })
    expect(parseCommand('/HELP')).toEqual({ type: 'help' })
  })

  it('/new 携带标题 / 不带标题', () => {
    expect(parseCommand('/new')).toEqual({ type: 'new', title: undefined })
    expect(parseCommand('/new 我的会话')).toEqual({ type: 'new', title: '我的会话' })
    expect(parseCommand('/new  a  b ')).toEqual({ type: 'new', title: 'a  b' })
  })

  it('/resume 带序号 / id 与不带参数', () => {
    expect(parseCommand('/resume')).toEqual({ type: 'resume', pick: undefined })
    expect(parseCommand('/resume 2')).toEqual({ type: 'resume', pick: '2' })
    expect(parseCommand('/resume  ab12cd ')).toEqual({ type: 'resume', pick: 'ab12cd' })
  })

  it('/clear 与 /tools', () => {
    expect(parseCommand('/clear')).toEqual({ type: 'clear' })
    expect(parseCommand('/tools')).toEqual({ type: 'tools' })
  })

  it('/hub 是 /tools 别名（同一命令）', () => {
    expect(parseCommand('/hub')).toEqual({ type: 'tools' })
  })

  it('未知命令返回 unknown 并保留名字', () => {
    expect(parseCommand('/foo bar')).toEqual({ type: 'unknown', name: 'foo' })
  })

  it('HELP_TEXT 覆盖全部命令名', () => {
    for (const name of ['new', 'resume', 'clear', 'help', 'tools', 'hub']) {
      expect(HELP_TEXT.includes(`/${name}`)).toBe(true)
    }
  })
})

describe('matchSlashCommands（候选层：/ 前缀匹配 + hub 别名）', () => {
  it('单独 /：全部 5 个命令（按 SLASH_COMMANDS 序）', () => {
    expect(matchSlashCommands('/')).toEqual(SLASH_COMMANDS)
    expect(SLASH_COMMANDS.map((c) => c.name)).toEqual(['new', 'resume', 'clear', 'help', 'tools'])
  })

  it('前缀匹配：/to → tools；/h → help（hub 别名不全词前缀吞并）', () => {
    expect(matchSlashCommands('/to')).toEqual([{ name: 'tools', desc: 'tool & plugin hub' }])
    expect(matchSlashCommands('/re')).toEqual([{ name: 'resume', desc: 'switch session' }])
    expect(matchSlashCommands('/h')).toEqual([{ name: 'help', desc: 'show help' }])
    expect(matchSlashCommands('/he')).toEqual([{ name: 'help', desc: 'show help' }])
  })

  it('hub 别名整词命中 → tools（/hub /hub x 均命中）', () => {
    expect(matchSlashCommands('/hub')).toEqual([{ name: 'tools', desc: 'tool & plugin hub' }])
    expect(matchSlashCommands('/Hub')).toEqual([{ name: 'tools', desc: 'tool & plugin hub' }])
    expect(matchSlashCommands('/hub x')).toEqual([{ name: 'tools', desc: 'tool & plugin hub' }])
  })

  it('带参命令按首 token 命中（/new 标题 → new；不判 unknown）', () => {
    expect(matchSlashCommands('/new 我的会话')).toEqual([
      { name: 'new', desc: 'start new session' },
    ])
    expect(matchSlashCommands('/resume 2')).toEqual([{ name: 'resume', desc: 'switch session' }])
  })

  it('无匹配返回空数组（UI 展示 unknown）；普通文本不触发', () => {
    expect(matchSlashCommands('/xyz')).toEqual([])
    expect(matchSlashCommands('hello')).toEqual([])
    expect(matchSlashCommands('')).toEqual([])
  })
})

describe('slashCycle（Tab 循环：wrap，len=0 → 0）', () => {
  it('正负方向均环绕', () => {
    expect(slashCycle(1, 5)).toBe(1)
    expect(slashCycle(1, 0)).toBe(0)
    expect(slashCycle(-1, 5)).toBe(4)
    expect(slashCycle(5, 5)).toBe(0)
    expect(slashCycle(7, 5)).toBe(2)
  })
})

describe('slashHintLine（候选行纯函数：当前项 accent+bold，其余 ghostFaint）', () => {
  it('选中项整段 accent/bold，非选中项带前导空格 ghostFaint/dim', () => {
    const line = slashHintLine(matchSlashCommands('/'), 2, '/', 80)
    expect(line.find((s) => s.text === '/clear')).toEqual({
      text: '/clear',
      color: COLOR.accent,
      dim: false,
      bold: true,
    })
    expect(line.find((s) => s.text === ' /new')).toEqual({
      text: ' /new',
      color: COLOR.ghostFaint,
      dim: true,
      bold: false,
    })
  })

  it('首项为选中（sel=0）：/new 无前导空格', () => {
    const line = slashHintLine(matchSlashCommands('/'), 0, '/', 80)
    expect(line.find((s) => s.text === '/new')?.color).toBe(COLOR.accent)
  })

  it('超宽时 clip 收尾（…）不换行', () => {
    const line = slashHintLine(matchSlashCommands('/'), 0, '/', 12)
    expect(line[line.length - 1]?.text).toBe('…')
  })

  it('无候选（unknown）：unknown: /<body> ghostFaint 行', () => {
    expect(slashHintLine([], 0, '/xyz', 80)).toEqual([
      { text: 'unknown: /xyz', color: COLOR.ghostFaint, dim: true },
    ])
    expect(slashHintLine([], 0, '/', 80)).toEqual([
      { text: 'unknown: /', color: COLOR.ghostFaint, dim: true },
    ])
  })
})
