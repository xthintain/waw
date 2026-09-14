import { describe, expect, it } from 'vitest'
import { ReasoningStreamMixer, ThinkTagParser } from '../src/wire/think-stream'

describe('ThinkTagParser', () => {
  it('跨 chunk 拆半截 <think> 标签', () => {
    const p = new ThinkTagParser()
    expect(p.push('hello <thi')).toEqual([{ type: 'text', text: 'hello ' }])
    expect(p.push('nk>plan')).toEqual([{ type: 'thinking', text: 'plan' }])
    expect(p.push('</th')).toEqual([])
    expect(p.push('ink>world')).toEqual([{ type: 'text', text: 'world' }])
    expect(p.finish()).toEqual([])
  })

  it('eof 时未闭合 think 仍产出 thinking', () => {
    const p = new ThinkTagParser()
    expect(p.push('<think>partial')).toEqual([{ type: 'thinking', text: 'partial' }])
    expect(p.finish()).toEqual([])
  })
})

describe('ReasoningStreamMixer', () => {
  it('同帧 reasoning + content：思考直播，正文挂起到 finish', () => {
    const m = new ReasoningStreamMixer()
    expect(m.push('a', 'hello')).toEqual([{ type: 'thinking', text: 'a' }])
    expect(m.push('b', 'world')).toEqual([{ type: 'thinking', text: 'b' }])
    expect(m.finish()).toEqual([{ type: 'text', text: 'helloworld' }])
  })

  it('隔帧交替 reasoning / content：正文不插队', () => {
    const m = new ReasoningStreamMixer()
    expect(m.push('a', undefined)).toEqual([{ type: 'thinking', text: 'a' }])
    expect(m.push(undefined, 'hello')).toEqual([])
    expect(m.push('b', undefined)).toEqual([{ type: 'thinking', text: 'b' }])
    expect(m.push(undefined, 'world')).toEqual([])
    expect(m.finish()).toEqual([{ type: 'text', text: 'helloworld' }])
  })

  it('content 一律挂起，直到 finish；工具轮可收成 thinking', () => {
    const m = new ReasoningStreamMixer()
    expect(m.push('plan', undefined)).toEqual([{ type: 'thinking', text: 'plan' }])
    expect(m.push(undefined, 'ans')).toEqual([])
    expect(m.push(undefined, 'wer')).toEqual([])
    expect(m.finish('thinking')).toEqual([{ type: 'thinking', text: 'answer' }])
  })

  it('无 reasoning 的纯正文也要等 finish', () => {
    const m = new ReasoningStreamMixer()
    expect(m.push(undefined, 'hi')).toEqual([])
    expect(m.finish()).toEqual([{ type: 'text', text: 'hi' }])
  })

  it('streamContent=true：正文随 chunk 直播，不再等 finish', () => {
    const m = new ReasoningStreamMixer(true)
    expect(m.push('a', 'hello')).toEqual([
      { type: 'thinking', text: 'a' },
      { type: 'text', text: 'hello' },
    ])
    expect(m.push(undefined, ' world')).toEqual([{ type: 'text', text: ' world' }])
    expect(m.finish()).toEqual([])
  })

  it('streamContent=true：无 reasoning 纯正文也逐 chunk 直播', () => {
    const m = new ReasoningStreamMixer(true)
    expect(m.push(undefined, 'hi')).toEqual([{ type: 'text', text: 'hi' }])
    expect(m.push(undefined, ' there')).toEqual([{ type: 'text', text: ' there' }])
    expect(m.finish()).toEqual([])
  })
})
