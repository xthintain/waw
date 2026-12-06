import { describe, expect, it } from 'vitest'
import { noteSurface, preferredSurface, surfaceOfTool, surfacesFromMessages } from './surfaces'

describe('surface rules', () => {
  it('maps a tool call to the pane that can show it', () => {
    expect(surfaceOfTool({ diff: '--- a' })).toBe('diff')
    expect(surfaceOfTool({})).toBe('console')
    expect(
      surfacesFromMessages([
        {
          id: 'm',
          role: 'assistant',
          text: '',
          thinking: [],
          tools: [
            {
              id: 't',
              name: 'apply_patch',
              description: '',
              status: 'done',
              args: '',
              result: '',
              diff: 'x',
            },
          ],
        },
      ]),
    ).toEqual(['diff'])
  })

  it('ranks built-in panes for auto-focus', () => {
    expect(preferredSurface(['tasks', 'console', 'diff'])).toBe('diff')
    expect(preferredSurface(['tasks'])).toBe('tasks')
    expect(preferredSurface([])).toBeNull()
  })

  it('never prefers or keeps the resting overview page over a working pane', () => {
    expect(preferredSurface(['overview', 'tasks'])).toBe('tasks')
    const next = noteSurface(
      { readySurfaces: [], activeSurface: 'overview', surfacePinned: false },
      'console',
    )
    expect(next.activeSurface).toBe('console')
    expect(next.readySurfaces).toEqual(['console'])
  })

  it('lets an apply-patch take an unpinned console stage', () => {
    const next = noteSurface(
      { readySurfaces: ['console'], activeSurface: 'console', surfacePinned: false },
      'diff',
    )
    expect(next.activeSurface).toBe('diff')
    expect(next.readySurfaces).toEqual(['console', 'diff'])
  })

  it('never steals a hand-picked built-in tab', () => {
    const next = noteSurface(
      { readySurfaces: ['console'], activeSurface: 'console', surfacePinned: true },
      'diff',
    )
    expect(next.activeSurface).toBe('console')
    expect(next.readySurfaces).toContain('diff')
  })

  it('never steals a plugin stage tab', () => {
    const next = noteSurface(
      {
        readySurfaces: ['console'],
        activeSurface: 'plugin:waw.browser:browser',
        surfacePinned: false,
      },
      'diff',
    )
    expect(next.activeSurface).toBe('plugin:waw.browser:browser')
    expect(next.readySurfaces).toContain('diff')
  })
})
