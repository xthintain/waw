/**
 * Spec workflow (spec-kit port): `spec::*` tools + the `specs/` index.
 *
 * It is a bundled mechanism rather than loose tools because it owns a workflow
 * across turns: features on disk, an artifact index rebuilt from them, and the
 * stage a feature has reached. Turning the module off hides the tools and the
 * prompt pointer; the files stay where they are.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { registerTools } from '../register-tools.js'
import { createSpecService } from './service.js'
import { SPEC_TOOL_NAMES, specTools } from './tools.js'

const PROMPT_SECTION = `## 规格（spec-kit）
做功能/计划时先 \`spec::index\` 看索引（feature、产物体量、分节锚点），再按当前阶段用 \`spec::read\` 读一节——不要整篇读。新需求用 \`spec::new\`；产物写回用 \`spec::write\`（replace/append/overwrite），写完索引自动重建。每个阶段的方法在对应的 \`waw-spec-*\` 技能书里，plan todo 的 \`skill\` 字段会指明读哪一本。`

export const specPlugin: BundledPlugin = {
  name: 'spec',
  summary: '规格工作流（spec-kit）：specs/ 索引 + spec::index/read/write/new',
  factory(api, host) {
    const service = createSpecService(host.paths.workspaceRoot)
    api.modules.declare({
      id: 'spec',
      summary:
        '规格工作流：specs/<NNN>-<slug>/ 产物与索引，按阶段读一节（spec::*）。关掉只隐藏工具与提示；已有文件保留。',
      owns: { tools: [...SPEC_TOOL_NAMES], promptSections: ['spec'] },
      api: service,
    })
    const prompt = api.prompt.section('spec', PROMPT_SECTION)
    if (!prompt.ok) {
      throw new Error(`spec prompt section could not be installed: ${prompt.reason ?? 'unknown'}`)
    }
    const registered = registerTools(host, specTools(service))
    if (!registered.ok) {
      throw new Error(`spec tools could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      api.prompt.section('spec', null)
      for (const name of SPEC_TOOL_NAMES) host.tools.unregister(name)
    }
  },
}
