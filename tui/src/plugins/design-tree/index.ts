/**
 * 执行树：把一次设计（新项目，或对现有项目的整体性修改/更新）变成副栏里可
 * 确认、可验证的节点树。
 *
 * 为什么是插件而不是散落的工具：它跨轮持有状态（树、当前分支、确认、验证
 * 结论），`/modules` 应当能一眼看到并关掉它，关掉后 `cmd::design::*` 与
 * turn-start 注入一起消失。
 *
 * 三层分工：
 * - `tree.ts` 纯规则；`store.ts` 磁盘（`.waw/design/<sessionId>.json`）
 * - `service.ts` 每会话串行 read→write→emit，模型与宿主确认共用
 * - 本文件只做装配：快照、事件、工具、turn-start、验证所需的 workflow 端口
 *
 * 验证通过 `api.modules.get('workflow').runs` 拿 run 注册表（本地声明形状，
 * 不 import workflow 源码）；workflow 关掉时 verify 明确报错，而不是假装通过。
 */
import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { BundledPlugin } from '../../plugin/bundled.js'
import { readSkillFile } from '../../plugin-hub/skill-book/read.js'
import { registerTools } from '../register-tools.js'
import { isSafeRelativePath } from './code-digest.js'
import { DESIGN_TOOL_NAMES, designTools } from './tools.js'
import type { DesignRunPort } from './run/ports.js'
import { createDesignService } from './service.js'
import { createDesignSnapshotStore } from './snapshot.js'
import { createDesignTurnStart } from './turn-start.js'
import { createWorkflowDesignVerifier, type DesignWorkflowPort } from './verification.js'

const DESIGN_SKILL_ID = 'waw-design-tree'

/** The workflow module's declaration, read structurally (see file header). */
interface WorkflowModuleApi {
  runs: DesignRunPort & DesignWorkflowPort
}

export const designTreePlugin: BundledPlugin = {
  name: 'design-tree',
  summary: '执行树（cmd::design::*）：模块→功能→能力节点、逐分支确认、阻塞式完整性验证',
  factory(api, host) {
    const snapshots = createDesignSnapshotStore(host.paths.configDir)
    const workspaceRoot = resolve(host.paths.workspaceRoot)
    const pathExists = (relPath: string): boolean => {
      if (!isSafeRelativePath(relPath)) return false
      const full = resolve(workspaceRoot, relPath)
      if (full !== workspaceRoot && !full.startsWith(workspaceRoot + sep)) return false
      return existsSync(full)
    }
    const service = createDesignService(
      host.paths.workspaceRoot,
      (tree, sessionId) => {
        host.emit({ type: 'design_tree_updated', tree }, sessionId)
        void snapshots.save(tree, sessionId).catch(() => {})
      },
      createWorkflowDesignVerifier(() => api.modules.get<WorkflowModuleApi>('workflow')?.runs, {
        pathExists,
      }),
      () => api.modules.get<WorkflowModuleApi>('workflow')?.runs,
    )

    api.modules.declare({
      id: 'design-tree',
      summary:
        '执行树：模型把设计表达成节点树，逐分支实现并确认，副栏可打回，收尾做阻塞式完整性验证（cmd::design::*）。关掉只是不再提供工具与注入；已有树文件保留。',
      owns: { tools: [...DESIGN_TOOL_NAMES], pipelines: ['turnStart'] },
      api: service,
    })

    // `service.read` normalizes runs a dead process left behind (interrupted
    // verification), which is exactly what the next turn must mention.
    const turnStart = createDesignTurnStart(
      (sessionId) => service.read(sessionId),
      () => api.modules.isEnabled('design-tree'),
    )
    const stage = api.modules.insertStage('turnStart', {
      id: 'design-tree',
      stage: turnStart.stage,
    })
    if (!stage.ok) {
      throw new Error(
        `design-tree turnStart stage could not be installed: ${stage.reason ?? 'unknown'}`,
      )
    }

    const registered = registerTools(
      host,
      designTools({
        service,
        method: () => {
          try {
            return readSkillFile({ skillsDir: host.paths.skillsDir, id: DESIGN_SKILL_ID }).content
          } catch {
            return null
          }
        },
      }),
    )
    if (!registered.ok) {
      throw new Error(
        `design-tree tools could not be registered: ${registered.reason ?? 'unknown'}`,
      )
    }

    return () => {
      for (const name of DESIGN_TOOL_NAMES) host.tools.unregister(name)
    }
  },
}
