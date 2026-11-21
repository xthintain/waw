import { describe, expect, it } from 'vitest'
import { DEMO_DESIGN_TREE } from '../fixtures'
import { designDocForEdit, parseDesignDoc, serializeDesignDoc } from './design-tree-doc'

const CANONICAL = `## 概述
命中审批规则时停下来等用户。

## 机制
- HITL 用户审阅阻塞：run 停在 pendingHitl，批准才执行。
- 一次性解锁：hitl_response 只解锁对应 toolCallId。

## 策略
- 只拦危险操作：rm -rf、写系统目录、部署。
- 超时按拒绝：默认 10 分钟。

## 架构
- 判定：business/agents/tool-approval-hitl.ts。`

describe('parseDesignDoc', () => {
  it('reads the canonical tag into sections and named decisions', () => {
    const sections = parseDesignDoc(CANONICAL)
    expect(sections.map((section) => section.title)).toEqual(['概述', '机制', '策略', '架构'])
    expect(sections[1].items).toEqual([
      { title: 'HITL 用户审阅阻塞', body: 'run 停在 pendingHitl，批准才执行。' },
      { title: '一次性解锁', body: 'hitl_response 只解锁对应 toolCallId。' },
    ])
  })

  it('keeps a legacy free-form tag under one section', () => {
    const sections = parseDesignDoc('会话、设计树与流式输出。验收：一轮对话内树实时更新。')
    expect(sections).toEqual([
      {
        title: '设计',
        items: [{ body: '会话、设计树与流式输出。验收：一轮对话内树实时更新。' }],
      },
    ])
  })

  it('accepts bare layer names without hashes', () => {
    const sections = parseDesignDoc(
      '机制\n- 断线不杀 run：只卸下推送 socket。\n验收\n- 重连不丢消息。',
    )
    expect(sections.map((section) => section.title)).toEqual(['机制', '验收'])
  })

  it('merges continuation lines into the item body', () => {
    const sections = parseDesignDoc('## 边界\n- 工具执行中中断：等当前工具退出。\n  不强杀子进程。')
    expect(sections[0].items[0]).toEqual({
      title: '工具执行中中断',
      body: '等当前工具退出。\n不强杀子进程。',
    })
  })

  it('reads ### as a named item', () => {
    const sections = parseDesignDoc('## 机制\n### HITL 用户审阅阻塞\nrun 停在 pendingHitl。')
    expect(sections[0].items).toEqual([
      { title: 'HITL 用户审阅阻塞', body: 'run 停在 pendingHitl。' },
    ])
  })
})

describe('demo design documents', () => {
  it('opens the HITL node as six named layers', () => {
    const node = DEMO_DESIGN_TREE.nodes.find((item) => item.title === '工具审批 HITL')
    expect(node).toBeTruthy()
    const sections = parseDesignDoc(node?.tag ?? '')
    expect(sections.map((section) => section.title)).toEqual([
      '概述',
      '机制',
      '策略',
      '架构',
      '边界',
      '验收',
    ])
    expect(sections[1].items.some((item) => item.title === 'HITL 用户审阅阻塞')).toBe(true)
  })

  it('keeps exactly one legacy tag so the fallback stays visible in demo', () => {
    const legacy = DEMO_DESIGN_TREE.nodes.filter((node) => {
      const sections = parseDesignDoc(node.tag)
      return sections.length === 1 && sections[0].title === '设计'
    })
    expect(legacy.map((node) => node.title)).toEqual(['文档'])
  })
})

describe('serializeDesignDoc', () => {
  it('round-trips parsed sections', () => {
    const sections = parseDesignDoc(CANONICAL)
    expect(parseDesignDoc(serializeDesignDoc(sections))).toEqual(sections)
  })

  it('leaves an unparseable tag alone for editing', () => {
    expect(designDocForEdit('  一段自由文本  ')).toBe('一段自由文本')
  })
})
