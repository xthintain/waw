import { describe, expect, it } from 'vitest'
import { currentMermaidTheme, isMermaidFence, renderMermaidSvg } from './mermaid-render'

function root(theme: string | null): Element {
  return {
    getAttribute: (name: string) => (name === 'data-theme' ? theme : null),
  } as unknown as Element
}

describe('isMermaidFence', () => {
  it('recognises the language class react-markdown emits', () => {
    expect(isMermaidFence('language-mermaid')).toBe(true)
    expect(isMermaidFence('shiki language-mermaid')).toBe(true)
  })

  it('leaves other fences alone', () => {
    expect(isMermaidFence('language-ts')).toBe(false)
    expect(isMermaidFence('')).toBe(false)
    expect(isMermaidFence(undefined)).toBe(false)
  })
})

describe('currentMermaidTheme', () => {
  it('follows the shell theme attribute', () => {
    expect(currentMermaidTheme(root('dark'))).toBe('dark')
    expect(currentMermaidTheme(root('light'))).toBe('neutral')
    expect(currentMermaidTheme(root(null))).toBe('neutral')
  })

  it('falls back to neutral outside a browser', () => {
    expect(currentMermaidTheme()).toBe('neutral')
  })
})

describe('renderMermaidSvg', () => {
  it('treats an empty fence as nothing to draw', async () => {
    await expect(renderMermaidSvg('   ')).resolves.toBeNull()
  })
})
