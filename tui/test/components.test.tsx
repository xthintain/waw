import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { Box, Text } from 'ink'
import { Overlay } from '../src/plugin/Overlay.js'
import { PluginRegistry } from '../src/plugin/PluginRegistry.js'
import { ToolsShelf } from '../src/panes/ToolsShelf.js'
import { StatusBar } from '../src/shell/StatusBar.js'
import type { MountedUI } from '../src/plugin/model.js'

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
  it('renders grouped tools, plugins, and skills', () => {
    const { lastFrame } = render(<ToolsShelf />)
    const f = lastFrame()
    expect(f).toContain('plugins')
    expect(f).toContain('tools')
    expect(f).toContain('skills')
    expect(f).toContain('shell::exec')
  })

  it('filters by query', () => {
    const { lastFrame } = render(<ToolsShelf query="browser" />)
    expect(lastFrame()).toContain('mcp-browser')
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
    const { lastFrame, unmount } = at(135)
    const f = lastFrame() ?? ''
    unmount()
    expect(f).toContain('/quit')
    expect(f).toContain('/reasoning')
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
