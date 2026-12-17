// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkdownBody } from './MarkdownBody'

afterEach(cleanup)

describe('MarkdownBody links (SEC-109)', () => {
  it('renders safe links with href and intercepts navigation', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { container } = render(
      <MarkdownBody text="[ok](https://example.com/page) [mail](mailto:a@b.com)" />,
    )
    const links = container.querySelectorAll('a')
    expect(links.length).toBe(2)
    const first = links[0] as HTMLAnchorElement
    expect(first.getAttribute('href')).toBe('https://example.com/page')
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    first.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(open).toHaveBeenCalledWith('https://example.com/page', '_blank', 'noopener,noreferrer')
    open.mockRestore()
  })

  it('does not emit an anchor for unsafe protocols', () => {
    const { container } = render(
      <MarkdownBody text="[bad](javascript:alert(1)) [data](data:text/html,x)" />,
    )
    expect(container.querySelectorAll('a').length).toBe(0)
    expect(container.textContent).toContain('bad')
  })
})
