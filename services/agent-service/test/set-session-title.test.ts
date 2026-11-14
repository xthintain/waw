import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { InMemorySessionStore } from '../src/business/session-store'
import {
  DEFAULT_SESSION_TITLE,
  buildSessionTitleNudge,
  isDefaultSessionTitle,
  normalizeSessionTitle,
  registerSetSessionTitleTool,
} from '../src/business/tools/builtin/set-session-title.tool'
import { setSessionUpdatedBroadcast } from '../src/business/session/session-event-bus'

describe('session::set_title', () => {
  it('normalize 截断并拒绝默认占位', () => {
    expect(normalizeSessionTitle('  修气泡布局  ')).toBe('修气泡布局')
    expect(normalizeSessionTitle(DEFAULT_SESSION_TITLE)).toEqual({
      error: 'title must not be the default placeholder',
    })
    expect(isDefaultSessionTitle(DEFAULT_SESSION_TITLE)).toBe(true)
    expect(isDefaultSessionTitle('你好')).toBe(false)
  })

  it('工具改名并广播', async () => {
    const sessions = new InMemorySessionStore()
    const rec = await sessions.create('u1', DEFAULT_SESSION_TITLE)
    const registry = new ToolRegistry()
    registerSetSessionTitleTool(registry, sessions)
    const events: Array<{ sessionId: string; title: string }> = []
    setSessionUpdatedBroadcast((p) => events.push(p))
    const handler = registry.get('session::set_title')?.handler
    expect(handler).toBeTruthy()
    const result = await handler!(
      { title: '排查虚拟滚动叠层' },
      {
        requestId: 'r1',
        signal: new AbortController().signal,
        userId: 'u1',
        sessionId: rec.id,
      },
    )
    expect(result.isError).toBeFalsy()
    expect((await sessions.get('u1', rec.id))!.title).toBe('排查虚拟滚动叠层')
    expect(events.at(-1)).toMatchObject({ sessionId: rec.id, title: '排查虚拟滚动叠层' })
    setSessionUpdatedBroadcast(null)
  })

  it('默认标题时有 system nudge', () => {
    expect(buildSessionTitleNudge(DEFAULT_SESSION_TITLE)).toContain('session::set_title')
    expect(buildSessionTitleNudge('已有标题')).toBeNull()
  })
})
