// 桌面壳的 TUI wire 类型与宿主契约的关系，用源码断言钉住：
//
// - `TuiAgentEvent` 是宿主 `AgentEvent` 的子集，只允许额外带桥接层自己的三个事件
//   （`host` / `host_restarted` / `stream_gap`）。宿主新增事件、或桌面自己发明一个
//   宿主从不发送的事件，都会让这条断言失败。
// - `TuiStreamBlock` 的 kind 与宿主 `StreamBlock` 一致。
//
// 逐字一致的叶子类型已收进 `@waw/shared-types` 的 tui-wire.ts，两边别名引用；
// 仍有字段级差异的（块字段、ContextStats、Suggestion、Parallel*）在这里记录，
// 不强行合并——合并属于协议变更。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const readRepo = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../../../${relative}`, import.meta.url)), 'utf8')

function slice(source: string, start: string, end: string): string {
  const from = source.indexOf(start)
  expect(from, `missing "${start}"`).toBeGreaterThanOrEqual(0)
  const to = source.indexOf(end, from + start.length)
  return to === -1 ? source.slice(from) : source.slice(from, to)
}

function literals(source: string, pattern: RegExp): string[] {
  return [...source.matchAll(pattern)].map((match) => match[1]!)
}

const desktop = readFileSync(fileURLToPath(new URL('./tui-types.ts', import.meta.url)), 'utf8')
const hostEvents = readRepo('tui/src/feed/events.ts')
const hostModel = readRepo('tui/src/ui-state/model.ts')

/** 桥接层自己合成的事件（宿主不发送）。 */
const BRIDGE_ONLY_EVENTS = ['host', 'host_restarted', 'stream_gap']

describe('desktop TUI wire types', () => {
  it('types every host event it consumes, and no event the host never sends', () => {
    const host = new Set(
      literals(
        slice(hostEvents, 'export type AgentEvent = SessionScoped &', '/** The event type'),
        /\{\s*type: '([a-z_]+)'/g,
      ),
    )
    const shell = literals(
      slice(desktop, 'export type TuiAgentEvent =', 'export type TuiRemoteAgentEvent'),
      /\{\s*type: '([a-z_]+)'/g,
    )
    expect(host.size).toBeGreaterThan(20)
    const unknown = shell.filter((type) => !host.has(type) && !BRIDGE_ONLY_EVENTS.includes(type))
    expect(unknown).toEqual([])
  })

  it('renders the same stream block kinds as the host', () => {
    const host = new Set(
      literals(
        slice(hostModel, 'export type StreamBlock =', 'export interface ThinkView'),
        /kind: '([a-z]+)'/g,
      ),
    )
    const shell = new Set(
      literals(
        slice(desktop, 'export type TuiStreamBlock =', 'export type TuiStoredReport'),
        /kind: '([a-z]+)'/g,
      ),
    )
    expect([...shell].sort()).toEqual([...host].sort())
  })
})
