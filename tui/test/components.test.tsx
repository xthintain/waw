import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { Box, Text } from 'ink'
import { Overlay } from '../src/plugin/Overlay.js'
import { PluginRegistry } from '../src/plugin/PluginRegistry.js'
import { ToolsShelf } from '../src/panes/ToolsShelf.js'
import { StatusBar } from '../src/shell/StatusBar.js'
import type { MountedUI } from '../src/plugin/model.js'
import type { ToolEntry } from '../src/input/toolIndex.js'

describe('Overlay', () => {
  it('renders title, lifecycle, pids, and children', () => {
    const { lastFrame } = render(
      <Overlay title="scan · defect" plugin="defect" lifecycle="active" pids={[4213]}>
        <Text>body</Text>
      </Overlay>,
    )
    const f = lastFrame()
    expect(f).toContain('scan · defect')
    expect(f).toContain('[active]')
    expect(f).toContain('pid')
    expect(f).toContain('4213')
    expect(f).toContain('body')
  })
})

describe('PluginRegistry', () => {
  it('renders a mounted plugin row with lifecycle and pids', () => {
    const plugins: Record<string, MountedUI> = {
      'defect.scan': {
        uiId: 'defect.scan',
        plugin: 'defect',
        title: 'scan',
        slot: 'overlay',
        lifecycle: 'active',
        pids: [1, 2],
      },
    }
    const { lastFrame } = render(<PluginRegistry plugins={plugins} cursor={0} />)
    const f = lastFrame()
    expect(f).toContain('defect')
    expect(f).toContain('[active]')
    expect(f).toContain('1,2')
  })
})

describe('ToolsShelf', () => {
  // The rows are handed IN — the component draws what the session has and must
  // never reach for an inventory of its own (that is how /tools came to show a
  // demo list while /plugins showed the truth).
  const items: ToolEntry[] = [
    { kind: 'tool', name: 'shell-exec', desc: 'run a pwsh command', state: 'loaded' },
    { kind: 'mcp', name: 'weather', desc: 'stdio · 2 tools', state: 'loaded' },
    { kind: 'skill', name: 'skill::design', desc: 'design discipline', state: 'idle' },
  ]

  it('groups the rows by kind', () => {
    const { lastFrame } = render(<ToolsShelf items={items} />)
    const f = lastFrame() ?? ''
    expect(f).toContain('plugins')
    expect(f).toContain('tools')
    expect(f).toContain('skills')
    expect(f).toContain('shell-exec')
  })

  it('filters by query', () => {
    const { lastFrame } = render(<ToolsShelf items={items} query="weather" />)
    expect(lastFrame()).toContain('weather')
  })
})

describe('StatusBar (footer never wraps)', () => {
  /** The bar at a pinned width (the testing library hardcodes 100 otherwise). */
  const at = (width: number) =>
    render(
      <Box width={width}>
        <StatusBar agentState="idle" layoutMode={false} grabbing={false} palette={null} />
      </Box>,
    )

  it('lists the whole roster — /quit included — when the terminal has room', () => {
    // 150, not 145: the roster grew by `/modules` and the bar's job is to show ALL
    // of it when it fits — measured again, the full row is now 143 columns wide
    // and `/quit` is the last to appear, at 150. The truncation rule below is what
    // protects narrower terminals, and it is still pinned.
    const { lastFrame, unmount } = at(150)
    const f = lastFrame() ?? ''
    unmount()
    expect(f).toContain('/quit')
    expect(f).toContain('/reasoning')
    expect(f).toContain('/config')
    expect(f).toContain('/model')
    expect(f).toContain('/modules')
    expect(f.split('\n')).toHaveLength(1)
  })

  it('truncates the roster rather than wrapping, so `enter send` never splits', () => {
    // Regression: registering `/quit` grew the roster past the 100-col budget
    // and the bar wrapped to two rows — which both split `enter send` across
    // lines and ate the row budget the stream had been clipped against.
    for (const width of [120, 100, 80]) {
      const { lastFrame, unmount } = at(width)
      const f = lastFrame() ?? ''
      unmount()
      expect(f.split('\n')).toHaveLength(1)
      expect(f).toContain('enter send')
    }
  })
})
