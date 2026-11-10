import { describe, expect, it } from 'vitest'
import { parseBtwMessage } from '../src/lib/btw'

describe('parseBtwMessage', () => {
  it('识别 /btw 后的问题并去掉命令词', () => {
    expect(parseBtwMessage('/btw 这个函数做什么？')).toEqual({ question: '这个函数做什么？' })
  })

  it('容忍多余空白与大小写', () => {
    expect(parseBtwMessage('  /BTW   why?  ')).toEqual({ question: 'why?' })
  })

  it('保留多行问题原文', () => {
    expect(parseBtwMessage('/btw 第一行\n第二行')).toEqual({ question: '第一行\n第二行' })
  })

  it('裸 /btw 不算旁路提问', () => {
    expect(parseBtwMessage('/btw')).toBeNull()
    expect(parseBtwMessage('/btw   ')).toBeNull()
  })

  it('不误匹配前缀相同的命令或句子中间的出现', () => {
    expect(parseBtwMessage('/btwx 问题')).toBeNull()
    expect(parseBtwMessage('顺便问下 /btw 是什么')).toBeNull()
    expect(parseBtwMessage('plain text')).toBeNull()
  })
})
