import { describe, expect, it } from 'vitest'
import { toolCapability } from './catalog'
import { toolCapability as webToolCapability } from '../../../../web/src/lib/tool-catalog'

describe('tool capability', () => {
  it('claims the structured result families', () => {
    expect(toolCapability('shell::exec').isShell).toBe(true)
    expect(toolCapability('cmd::apply_patch').isPatch).toBe(true)
    expect(toolCapability('workflow::run').isWorkflowRun).toBe(true)
    expect(toolCapability('workflow::fill_run').isWorkflowRun).toBe(true)
    expect(toolCapability('plugin::install').isInstall).toBe(true)
    expect(toolCapability('web::search').isSearchResults).toBe(true)
    expect(toolCapability('code::syntax').isDiagnostics).toBe(true)
    expect(toolCapability('fs::list_dir').isFileList).toBe(true)
    expect(toolCapability('bdy::ls').isFileList).toBe(true)
    expect(toolCapability('mem::read_graph').isMemoryGraph).toBe(true)
  })

  it('does not claim neighbours that return a different shape', () => {
    expect(toolCapability('plugin::search').isInstall).toBe(false)
    expect(toolCapability('web::fetch').isSearchResults).toBe(false)
    expect(toolCapability('code::map').isDiagnostics).toBe(false)
    expect(toolCapability('fs::read_file').isFileList).toBe(false)
    expect(toolCapability('bdy::search').isFileList).toBe(false)
    expect(toolCapability('mem::search_nodes').isMemoryGraph).toBe(false)
    expect(toolCapability('workflow::validate').isWorkflowRun).toBe(false)
    expect(toolCapability('misc::echo')).toEqual({
      isShell: false,
      isPatch: false,
      isWorkflowRun: false,
      isInstall: false,
      isSearchResults: false,
      isDiagnostics: false,
      isFileList: false,
      isMemoryGraph: false,
    })
  })

  it('accepts the explicit category when the name has no prefix', () => {
    expect(toolCapability('run_command').isShell).toBe(true)
    expect(toolCapability('bash').isShell).toBe(true)
    expect(toolCapability('ls', 'bdy').isFileList).toBe(true)
    expect(toolCapability('install', 'plugin').isInstall).toBe(true)
  })

  it('agrees with web on every capability both ends know', () => {
    // The two dictionaries are deliberately separate files (Phase 1 decision:
    // two copies + a comparability test, not a shared package yet). If this
    // fails, one end changed its rule without the other.
    const names = [
      'shell::exec',
      'shell::list',
      'shell::register',
      'cmd::apply_patch',
      'fs::apply_patch',
      'workflow::run',
      'workflow::fill_run',
      'workflow::validate',
      'plugin::install',
      'plugin::search',
      'web::search',
      'web::fetch',
      'code::syntax',
      'code::map',
      'fs::list_dir',
      'bdy::ls',
      'mem::read_graph',
      'browser_use',
      'misc::echo',
    ]
    for (const name of names) {
      const desktop = toolCapability(name)
      const web = webToolCapability(name)
      expect(
        {
          isShell: desktop.isShell,
          isPatch: desktop.isPatch,
          isWorkflowRun: desktop.isWorkflowRun,
          isInstall: desktop.isInstall,
        },
        name,
      ).toEqual(web)
    }
  })
})
