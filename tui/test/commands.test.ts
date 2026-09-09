// 斜杠命令解析测试：/new /resume /clear /help /tools /未知 /非命令。
import { describe, expect, it } from 'vitest'
import { HELP_TEXT, parseCommand } from '../src/state/commands.js'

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
