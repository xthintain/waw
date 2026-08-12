import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MarkdownBody } from '../src/components/MarkdownBody'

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
})
