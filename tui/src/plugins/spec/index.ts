/**
 * Spec workflow (spec-kit): one capability tool per artifact + its method book.
 *
 * It is a bundled mechanism rather than loose tools because it owns a workflow
 * across turns: features on disk, an artifact index rebuilt from them, and the
 * stage a feature has reached. Turning the module off hides the tools and the
 * prompt pointer; the files stay where they are.
 *
 * ROOT: spec files are project content, so every call resolves the conversation's
 * own root — `localRootFor` locally, the bound remote workspace when there is
 * one. The host's start directory is only the fallback for a conversation that
 * never bound a project; it used to be the only root, which wrote specs into the
 * program's own checkout while the model worked in a different repository.
 */
import type { TemplateRow } from '@waw/plan-core'
import { getRemoteWorkspace, localRootFor } from '../../agent/session-workspace.js'
import { remoteToolRouting } from '../../agent/remote/routing.js'
import type { ToolContext, ToolDefinition, ToolHandler } from '../../agent/types.js'
import type { BundledPlugin } from '../../plugin/bundled.js'
import { readSkillFile } from '../../plugin-hub/skill-book/read.js'
import { registerTools } from '../register-tools.js'
import { remoteSpecIo, type SpecIo } from './io.js'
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
    const serviceForRoot = (root: string, io: SpecIo | undefined, kind: string): SpecService => {
      const key = `${kind}:${root}`
      const cached = services.get(key)
      if (cached) return cached
      const created = io ? createSpecService(root, io) : createSpecService(root)
      services.set(key, created)
      return created
    }

    function serviceFor(
      ctx: ToolContext,
    ): { ok: true; service: SpecService } | { ok: false; error: string } {
      const remote = getRemoteWorkspace(ctx.sessionId)
      if (remote) {
        const primitives = remoteToolRouting.workspacePort(ctx.sessionId)
        if (!primitives) {
          return {
            ok: false,
            error: `当前会话绑定 ssh://${remote.sshHost}${remote.root}，但远端传输没有安装（remote-bridge 插件缺失）。spec 文件没有读写；不要改用本机目录。`,
          }
        }
        return {
          ok: true,
          service: serviceForRoot(remote.root, remoteSpecIo(primitives, remote.root), 'remote'),
        }
      }
      return {
        ok: true,
        service: serviceForRoot(
          localRootFor(ctx.sessionId, host.paths.workspaceRoot),
          undefined,
          'local',
        ),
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
        forRoot: (root: string) => serviceForRoot(root, undefined, 'local'),
        planSteps: () => SPEC_PLAN_STEPS,
      } satisfies SpecModuleApi,
    })
    const prompt = api.prompt.section('spec', PROMPT_SECTION)
    if (!prompt.ok) {
      throw new Error(`spec prompt section could not be installed: ${prompt.reason ?? 'unknown'}`)
    }
    // Spec artifacts live in the conversation's workspace, so the tools are
    // workspace-scoped. The service reads and writes through `remoteSpecIo` when
    // the conversation is bound to a remote host, so a remote session gets the
    // same capability instead of writing into a local lookalike.
    const tools = specTools({ serviceFor, method }).map(
      ([definition, handler]) =>
        [{ ...definition, scope: 'workspace' as const, remoteHandler: true as const }, handler] as [
          ToolDefinition,
          ToolHandler,
        ],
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
