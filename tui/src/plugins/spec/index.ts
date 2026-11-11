/**
 * Spec workflow (spec-kit): one capability tool per artifact + its method book.
 *
 * It is a bundled mechanism rather than loose tools because it owns a workflow
 * across turns: features on disk, an artifact index rebuilt from them, and the
 * stage a feature has reached. Turning the module off hides the tools and the
 * prompt pointer; the files stay where they are.
 *
 * ROOT: spec files are project content, so every call resolves the conversation's
 * own LOCAL root (`localRootFor`). The host's start directory is only the fallback
 * for a conversation that never bound a project — it used to be the only root,
 * which wrote specs into the program's own checkout while the model worked in a
 * different (or remote) repository. A remote binding is refused rather than
 * silently written to the wrong machine.
 */
import type { TemplateRow } from '@waw/plan-core'
import { getRemoteWorkspace, localRootFor } from '../../agent/session-workspace.js'
import type { ToolContext, ToolDefinition, ToolHandler } from '../../agent/types.js'
import type { BundledPlugin } from '../../plugin/bundled.js'
import { readSkillFile } from '../../plugin-hub/skill-book/read.js'
import { registerTools } from '../register-tools.js'
import { SPEC_PLAN_STEPS } from './plan-steps.js'
import { createSpecService, type SpecService } from './service.js'
import { SPEC_TOOL_NAMES, specTools } from './tools.js'

const PROMPT_SECTION = `## 规格（spec-kit）
每个能力一个工具，调用时会自动带上对应方法书：spec::new、spec::specify、spec::clarify、spec::plan、spec::research、spec::data-model、spec::contracts、spec::quickstart、spec::tasks、spec::tests、spec::analyze、spec::checklist、spec::implement、spec::verify、spec::constitution。
先用 \`spec::index\` 看已有 feature 与产物；读正文用 \`spec::read\`（一次一节）。不要再找 specs 目录、也不要手建——工具自己定位当前会话的工作区。`

/** The module API the host's read-only /spec/* routes use. */
export interface SpecModuleApi {
  forRoot(root: string): SpecService
  /**
   * The feature plan this module contributes to Plan mode.
   *
   * Plan mode asks for these rows at create time instead of hard-coding spec
   * steps itself; when this module is off, plan-core's plain feature template
   * is used and nothing in the plan names `spec::*` or `waw-spec-*`.
   */
  planSteps(): readonly TemplateRow[]
}

export const specPlugin: BundledPlugin = {
  name: 'spec',
  summary: '规格工作流（spec-kit）：一能力一工具，自带方法书',
  factory(api, host) {
    const services = new Map<string, SpecService>()
    const serviceForRoot = (root: string): SpecService => {
      const cached = services.get(root)
      if (cached) return cached
      const created = createSpecService(root)
      services.set(root, created)
      return created
    }

    function serviceFor(
      ctx: ToolContext,
    ): { ok: true; service: SpecService } | { ok: false; error: string } {
      const remote = getRemoteWorkspace(ctx.sessionId)
      if (remote) {
        return {
          ok: false,
          error: `spec 只作用于本地工作区；当前会话绑定 ssh://${remote.sshHost}${remote.root}。请在本地工作区操作，或由用户解除远端绑定。`,
        }
      }
      return {
        ok: true,
        service: serviceForRoot(localRootFor(ctx.sessionId, host.paths.workspaceRoot)),
      }
    }

    const method = (id: string): string | null => {
      try {
        return readSkillFile({ skillsDir: host.paths.skillsDir, id }).content
      } catch {
        return null
      }
    }

    api.modules.declare({
      id: 'spec',
      summary:
        '规格工作流：specs/<NNN>-<slug>/ 产物与索引，按能力分工具并自动带方法书。关掉只隐藏工具与提示；已有文件保留。',
      owns: { tools: [...SPEC_TOOL_NAMES], promptSections: ['spec'] },
      api: {
        forRoot: serviceForRoot,
        planSteps: () => SPEC_PLAN_STEPS,
      } satisfies SpecModuleApi,
    })
    const prompt = api.prompt.section('spec', PROMPT_SECTION)
    if (!prompt.ok) {
      throw new Error(`spec prompt section could not be installed: ${prompt.reason ?? 'unknown'}`)
    }
    // Spec artifacts live in the conversation's workspace, so the tools are
    // workspace-scoped: a remote-bound session gets them hidden (there is no
    // remote implementation) instead of them writing into a local lookalike.
    const tools = specTools({ serviceFor, method }).map(
      ([definition, handler]) =>
        [{ ...definition, scope: 'workspace' as const }, handler] as [ToolDefinition, ToolHandler],
    )
    const registered = registerTools(host, tools)
    if (!registered.ok) {
      throw new Error(`spec tools could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      api.prompt.section('spec', null)
      for (const name of SPEC_TOOL_NAMES) host.tools.unregister(name)
    }
  },
}
