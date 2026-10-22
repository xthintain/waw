// parse：/ 与 $ 光标触发器、replaceRange（补全替换核心）。
import { describe, expect, it } from 'vitest'
import { detectActiveTrigger, parseInvocation, replaceRange } from '../src/lib/slash/parse'

describe('parseInvocation 边界', () => {
  it('空行/无前缀/仅前缀 → null', () => {
    expect(parseInvocation('')).toBeNull()
    expect(parseInvocation('   ')).toBeNull()
    expect(parseInvocation('hello /world')).toBeNull()
    expect(parseInvocation('/')).toBeNull()
    expect(parseInvocation('$   ')).toBeNull()
  })

  it('命令大小写归一、args 去首尾空白、raw 为 trim 后原文', () => {
    const p = parseInvocation('  /Goal   SHIP widget  ')
    expect(p).toEqual({
      prefix: '/',
      command: 'goal',
      args: 'SHIP widget',
      raw: '/Goal   SHIP widget',
    })
  })

  it('无 args 时 args 为空串', () => {
    expect(parseInvocation('/plan')?.args).toBe('')
  })
})

describe('detectActiveTrigger / 触发', () => {
  it('行首 / → 触发器（query 为光标前的命令段）', () => {
    const t = detectActiveTrigger('/wor', 4)
    expect(t).toEqual({ prefix: '/', start: 0, query: 'wor' })
  })

  it('空白后的 $ 也触发，start 指向 $ 位置', () => {
    const text = 'use $ski'
    const t = detectActiveTrigger(text, text.length)
    expect(t).toEqual({ prefix: '$', start: 4, query: 'ski' })
  })

  it('光标不在触发段（后有空格续写）→ null', () => {
    expect(detectActiveTrigger('/goal ', 6)).toBeNull()
    expect(detectActiveTrigger('plain text', 10)).toBeNull()
  })

  it('@ 优先于 /：正文中的 / 不误触发', () => {
    const text = '看 @docs/ 里的 /workflow'
    const at = text.indexOf('@')
    const t = detectActiveTrigger(text, at + 4)
    expect(t?.prefix).toBe('@')
    expect(t?.query).toBe('doc')
  })
})

describe('replaceRange', () => {
  it('替换 [start,end) 并把光标放到插入文本之后', () => {
    const r = replaceRange('/wor', 0, 4, '/workflow ')
    expect(r).toEqual({ text: '/workflow ', cursor: 10 })
  })

  it('保留区间外的前后文本', () => {
    const r = replaceRange('use $ski now', 4, 8, '$skills')
    expect(r.text).toBe('use $skills now')
    expect(r.cursor).toBe(11)
  })

  it('插入空串等价于删除', () => {
    const r = replaceRange('aXXb', 1, 3, '')
    expect(r).toEqual({ text: 'ab', cursor: 1 })
  })
})
