// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ToolCard } from '../types'
import { ResponseCard } from './ResponseCard'
import { ThinkingBlock } from './ThinkingBlock'
import { ToolBatchList } from './ToolBatch'
import { ToolRow } from './ToolRow'

vi.mock('../store', () => ({
  useDesktop: () => ({
    session: { id: 's-test' },
    dispatch: vi.fn(),
    regenerate: vi.fn(),
  }),
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  })
})

function makeTool(overrides: Partial<ToolCard> & { id: string }): ToolCard {
  return {
    name: 'fs::read',
    description: 'Read file',
    status: 'done',
    args: 'README.md',
    result: 'ok',
    ...overrides,
  }
}

function makeMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'm1',
    role: 'assistant',
    text: '',
    tools: [],
    thinking: [],
    ...overrides,
  }
}

describe('thinking dedup across ResponseCard / ToolBatch / ToolRow', () => {
  it('renders only one think card when message.thinking matches tool.thinking across multiple tools', () => {
    const message = makeMessage({
      thinking: [
        {
          id: 'th-1',
          text: 'Inspect repo\nstructure first',
          status: 'done',
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_002_000,
        },
      ],
      tools: [
        makeTool({ id: 't1', thinking: 'Inspect repo   structure first' }),
        makeTool({ id: 't2', thinking: 'Inspect repo\n  structure first' }),
      ],
    })
    const { container } = render(<ResponseCard message={message} />)
    const batchToggle = container.querySelector('button.tool-batch-head')
    expect(batchToggle).toBeTruthy()
    fireEvent.click(batchToggle!)

    expect(container.querySelectorAll('.think-card')).toHaveLength(1)
    expect(container.querySelectorAll('.tool-card')).toHaveLength(2)
  })

  it('keeps tool.thinking suppressed when it matches the joined multi-part message.thinking', () => {
    const message = makeMessage({
      thinking: [
        {
          id: 'th-1',
          text: 'Step one.',
          status: 'done',
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_001_000,
        },
        {
          id: 'th-2',
          text: 'Step two.',
          status: 'done',
          startedAt: 1_700_000_001_000,
          finishedAt: 1_700_000_002_000,
        },
      ],
      tools: [makeTool({ id: 't1', thinking: 'Step one.  Step two.' })],
    })
    const { container } = render(<ResponseCard message={message} />)
    fireEvent.click(container.querySelector('button.tool-batch-head')!)

    // ThinkBatchList collapses 2+ parts into one .think-batch; ToolRow must not add a .tool-row-stack.
    expect(container.querySelectorAll('.tool-row-stack')).toHaveLength(0)
    expect(container.querySelectorAll('.think-batch')).toHaveLength(1)
    fireEvent.click(container.querySelector('button.think-batch-head')!)
    expect(container.querySelectorAll('.think-card')).toHaveLength(2)
  })

  it('renders tool.thinking when message.thinking is empty (demo/history mode)', () => {
    const message = makeMessage({
      thinking: [],
      tools: [makeTool({ id: 't1', thinking: 'Check package scripts' })],
    })
    const { container } = render(<ResponseCard message={message} />)
    fireEvent.click(container.querySelector('button.tool-batch-head')!)

    expect(container.querySelectorAll('.tool-row-stack')).toHaveLength(1)
    expect(container.querySelectorAll('.think-card')).toHaveLength(1)
    expect(container.querySelector('.think-card-preview')?.textContent).toBe(
      'Check package scripts',
    )
  })

  it('deduplicates identical tool.thinking within the same batch when message.thinking is empty', () => {
    const tools = [
      makeTool({ id: 't1', thinking: 'Shared parallel thought' }),
      makeTool({ id: 't2', thinking: 'Shared   parallel\nthought' }),
      makeTool({ id: 't3', thinking: 'Distinct follow-up thought' }),
    ]
    const { container } = render(<ToolBatchList tools={tools} />)
    fireEvent.click(container.querySelector('button.tool-batch-head')!)

    expect(container.querySelectorAll('.tool-row-stack')).toHaveLength(2)
    const previews = Array.from(container.querySelectorAll('.think-card-preview')).map(
      (el) => el.textContent,
    )
    expect(previews).toEqual(['Shared parallel thought', 'Distinct follow-up thought'])
  })
})

describe('persistent timers and visibilitychange refresh', () => {
  it('keeps continuous ToolRow timing across unmount and remount using tool.startedAt', () => {
    vi.useFakeTimers()
    const base = 1_700_000_000_000
    vi.setSystemTime(base + 5_000)
    const tool = makeTool({ id: 't-run', status: 'running', startedAt: base })

    const first = render(<ToolRow tool={tool} />)
    expect(first.container.querySelector('.ta-time')?.textContent).toBe('5s…')
    first.unmount()

    vi.setSystemTime(base + 12_000)
    const second = render(<ToolRow tool={tool} />)
    expect(second.container.querySelector('.ta-time')?.textContent).toBe('12s…')

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    })
    vi.setSystemTime(base + 20_000)
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(second.container.querySelector('.ta-time')?.textContent).toBe('20s…')
  })

  it('keeps continuous ToolBatch timing across remount and includes finished tool durations', () => {
    vi.useFakeTimers()
    const base = 1_700_000_000_000
    vi.setSystemTime(base + 7_000)
    const tools = [
      makeTool({ id: 't-done', status: 'done', durationMs: 3_000 }),
      makeTool({ id: 't-run', status: 'running', startedAt: base }),
    ]

    const first = render(<ToolBatchList tools={tools} />)
    expect(first.container.querySelector('.tool-batch-time')?.textContent).toBe('10s…')
    first.unmount()

    vi.setSystemTime(base + 15_000)
    const second = render(<ToolBatchList tools={tools} />)
    expect(second.container.querySelector('.tool-batch-time')?.textContent).toBe('18s…')

    vi.setSystemTime(base + 21_000)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(second.container.querySelector('.tool-batch-time')?.textContent).toBe('24s…')
  })
})

describe('ThinkingBlock timing boundary guards', () => {
  it('omits duration when startedAt is 0 while streaming', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_767_000_000_000)
    const { container } = render(
      <ThinkingBlock
        block={{
          id: 'th-zero',
          text: 'Streaming without start clock',
          status: 'streaming',
          startedAt: 0,
        }}
      />,
    )
    expect(container.querySelector('.think-card-time')?.textContent).toBe('…')
  })

  it('ignores non-finite finishedAt and renders valid tool thinkingMs', () => {
    const invalid = render(
      <ThinkingBlock
        block={{
          id: 'th-nan',
          text: 'Done invalid',
          status: 'done',
          startedAt: 0,
          finishedAt: Number.NaN,
        }}
      />,
    )
    expect(invalid.container.querySelector('.think-card-time')?.textContent).toBe('')
    invalid.unmount()

    const valid = render(
      <ThinkingBlock
        block={{
          id: 'th-ms',
          text: 'Done valid',
          status: 'done',
          startedAt: 0,
          finishedAt: 2_500,
        }}
      />,
    )
    expect(valid.container.querySelector('.think-card-time')?.textContent).toBe('2s')
  })
})
