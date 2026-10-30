import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MarkdownBody } from '../src/components/MarkdownBody'

vi.mock('mermaid', () => ({
  default: {
    initialize: () => undefined,
    render: async (id: string) => ({ svg: `<svg id="${id}"></svg>` }),
  },
}))

describe('MarkdownBody', () => {
  it('把挤成一段的工具清单渲染成列表且不拆 code', () => {
    const raw =
      '**内置工具（13个，已连接）**：`echo` — 原样返回文本验证连接，`calculator` — 基础四则运算，`http_fetch` — 发起 GET 请求'
    const { container } = render(<MarkdownBody text={raw} />)
    const items = container.querySelectorAll('li')
    expect(items.length).toBeGreaterThanOrEqual(3)
    const codes = [...container.querySelectorAll('li code')].map((el) => el.textContent)
    expect(codes).toEqual(expect.arrayContaining(['echo', 'calculator', 'http_fetch']))
    // 行内 code 保持 nowrap，避免中途断词
    for (const el of container.querySelectorAll('li code')) {
      expect(el.className).toMatch(/whitespace-nowrap/)
    }
    expect(screen.getByText(/内置工具/)).toBeTruthy()
  })

  it('把 ```mermaid 围栏渲染成图，而不是包在 <pre> 里的源码', async () => {
    const raw = ['流程：', '', '```mermaid', 'graph TD', '  A[开始] --> B[结束]', '```'].join('\n')
    const { container } = render(<MarkdownBody text={raw} />)
    await waitFor(() => expect(container.querySelector('.md-mermaid svg')).toBeTruthy())
    expect(container.querySelector('pre')).toBeNull()
  })

  it('普通代码围栏仍然是 <pre>', () => {
    const raw = ['```ts', 'const a = 1', '```'].join('\n')
    const { container } = render(<MarkdownBody text={raw} />)
    expect(container.querySelector('pre code')?.textContent).toContain('const a = 1')
    expect(container.querySelector('.md-mermaid')).toBeNull()
  })
})
