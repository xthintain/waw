// 工具目录元数据与能力识别（tool-catalog）——覆盖 categoryMeta / toolCapability 非 shell 分支 / toolDisplayName。
import { describe, expect, it } from 'vitest'
import {
  TOOL_CATEGORY_DEFAULT,
  categoryMeta,
  toolCapability,
  toolDisplayName,
} from '../src/lib/tool-catalog'

describe('categoryMeta', () => {
  it('已知分类返回自身 meta，未知或缺省回退到默认', () => {
    expect(categoryMeta('shell')).not.toEqual(categoryMeta('fs'))
    expect(categoryMeta('shell').icon).toBe('💻')
    expect(categoryMeta('not-a-category')).toEqual(categoryMeta())
    expect(categoryMeta(undefined)).toEqual(categoryMeta())
    expect(TOOL_CATEGORY_DEFAULT).toBeTruthy()
  })
})

describe('toolCapability', () => {
  it('apply_patch 分支：endsWith(::apply_patch) 识别为补丁', () => {
    expect(toolCapability('cmd::apply_patch').isPatch).toBe(true)
    expect(toolCapability('fs::apply_patch').isPatch).toBe(true)
    expect(toolCapability('cmd::apply_patch').isShell).toBe(false)
  })

  it('workflow 分支：::run / ::fill_run 且 category=workflow', () => {
    expect(toolCapability('workflow::run', 'workflow').isWorkflowRun).toBe(true)
    expect(toolCapability('workflow::fill_run', 'workflow').isWorkflowRun).toBe(true)
    // category 不是 workflow 时不误判（cat 优先于名称前缀）
    expect(toolCapability('workflow::run', 'misc').isWorkflowRun).toBe(false)
    // cat 缺省时由名称前缀推导（workflow::run → workflow）故裸调也命中
    expect(toolCapability('workflow::run').isWorkflowRun).toBe(true)
    expect(toolCapability('misc::run').isWorkflowRun).toBe(false)
  })

  it('plugin::install 且 category=plugin 时识别为安装', () => {
    expect(toolCapability('plugin::install', 'plugin').isInstall).toBe(true)
    // cat 缺省时由名称前缀推导（plugin::install → plugin）故裸调也命中
    expect(toolCapability('plugin::install').isInstall).toBe(true)
    expect(toolCapability('cmd::install', 'plugin').isInstall).toBe(true)
  })

  it('不匹配任何分支时返回全 false 的空能力', () => {
    const cap = toolCapability('echo', 'misc')
    expect(cap).toEqual({
      isShell: false,
      isPatch: false,
      isWorkflowRun: false,
      isInstall: false,
    })
  })

  it('shell 分支：bash/run_command 名称或 shell 分类', () => {
    expect(toolCapability('bash', 'misc').isShell).toBe(true)
    expect(toolCapability('run_command', 'shell').isShell).toBe(true)
    // 传入的 category 优先于名称前缀
    expect(toolCapability('fs::read_file', 'shell').isShell).toBe(true)
    expect(toolCapability('shell::exec', 'fs').isShell).toBe(false)
    expect(toolCapability('shell::exec').isShell).toBe(true)
  })
})

describe('toolDisplayName', () => {
  it('剥离 cmd:: 前缀', () => {
    expect(toolDisplayName('cmd::apply_patch')).toBe('apply_patch')
  })

  it('无前缀时原样返回', () => {
    expect(toolDisplayName('shell::exec')).toBe('shell::exec')
    expect(toolDisplayName('echo')).toBe('echo')
  })
})
