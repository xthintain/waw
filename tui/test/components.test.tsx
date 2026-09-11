import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { Text } from 'ink'
import { Overlay } from '../src/plugin/Overlay.js'
import { PluginRegistry } from '../src/plugin/PluginRegistry.js'
import { ToolsShelf } from '../src/panes/ToolsShelf.js'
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
