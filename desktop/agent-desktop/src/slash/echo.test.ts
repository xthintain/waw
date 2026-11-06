import { describe, expect, it } from 'vitest'
import { splitSlashEcho } from './echo'

describe('splitSlashEcho', () => {
  it('reads a bare command', () => {
    expect(splitSlashEcho('/init')).toEqual({ command: 'init', args: '' })
  })

  it('keeps the arguments the person typed', () => {
    expect(splitSlashEcho('/goal 补齐 P1 只读出口')).toEqual({
      command: 'goal',
      args: '补齐 P1 只读出口',
    })
  })

  it('accepts a multi-line tail', () => {
    expect(splitSlashEcho('/btw 这两行\n能读完吗')?.args).toBe('这两行\n能读完吗')
  })

  it('leaves prose that merely starts with a slash as a bubble', () => {
    expect(splitSlashEcho('/etc/hosts 里这条记录有问题')).toBeNull()
    expect(splitSlashEcho('看看 /init 做了什么')).toBeNull()
    expect(splitSlashEcho('普通消息')).toBeNull()
  })
})
