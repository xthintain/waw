/**
 * 计划的起始模板：kind 选流程，weight 选深度。
 *
 * 模板只是草稿，创建后由模型用 `add_todo` / `update_todo` / `delete_todo`
 * 裁成可执行的 todo。这里只负责「起始形状」——阶段（locate / implement /
 * verify）、步骤键与顺序——不决定运行时行为。
 */
import type { PlanKind, PlanStage, PlanTodo, PlanWeight } from './types.js'
import { slugify } from './invariants.js'

export interface TemplateRow {
  scaffoldStep: string
  title: string
  stage: PlanStage
}

/**
 * The starting plan for each kind, ordered locate → implement → verify.
 *
 * The stage is carried on the row, not inferred at read time, because a row's
 * title may be rewritten (`update_todo` takes a title) while the step it stands
 * for stays the same.
 */
export const PLAN_TEMPLATES: Record<PlanKind, TemplateRow[]> = {
  project: [
    { scaffoldStep: 'gather-requirements', title: '采集主题与必须询问项', stage: 'locate' },
    { scaffoldStep: 'freeze-decisions', title: '固化技术决策（门槛 Q71–Q74）', stage: 'locate' },
    {
      scaffoldStep: 'write-principles',
      title: '写 docs/project-principles.md',
      stage: 'implement',
    },
    { scaffoldStep: 'scaffold-dirs', title: '初始化目录与工程配置', stage: 'implement' },
    { scaffoldStep: 'logging-baseline', title: '日志 / request id 骨架就位', stage: 'implement' },
    { scaffoldStep: 'verify', title: '跑通最小闭环并记录验证', stage: 'verify' },
  ],
  // spec-kit driven: each step names an artifact to write and the book that
  // explains the step. `stageSkillId` maps the scaffold step to that book, so the
  // model reads one method at a time instead of a wall of planning rules.
  feature: [
    { scaffoldStep: 'specify', title: '写规格：用户故事、FR/SC、验收场景', stage: 'locate' },
    { scaffoldStep: 'clarify', title: '消歧：≤3 个问题一次问全并记录', stage: 'locate' },
    { scaffoldStep: 'spec-plan', title: '技术计划：上下文、原则检查、影响面', stage: 'locate' },
    { scaffoldStep: 'spec-tasks', title: '任务拆分：T###、[P]、按用户故事', stage: 'locate' },
    { scaffoldStep: 'spec-analyze', title: '一致性分析：覆盖、重复、歧义', stage: 'locate' },
    { scaffoldStep: 'spec-implement', title: '按 tasks.md 逐项实现并勾选', stage: 'implement' },
    { scaffoldStep: 'spec-verify', title: '验收对照 SC + 勾 checklist', stage: 'verify' },
  ],
  problem: [
    { scaffoldStep: 'reproduce', title: '稳定复现与现象记录', stage: 'locate' },
    { scaffoldStep: 'hypothesize', title: '假设与排除顺序', stage: 'locate' },
    { scaffoldStep: 'evidence', title: '收集证据（日志/代码路径）', stage: 'locate' },
    { scaffoldStep: 'fix', title: '最小修复', stage: 'implement' },
    { scaffoldStep: 'regression', title: '回归验证', stage: 'verify' },
    { scaffoldStep: 'postmortem', title: '简要复盘', stage: 'verify' },
  ],
}

/**
 * The feature template when the spec module is switched off.
 *
 * `PLAN_TEMPLATES.feature` is the spec-kit workflow: its rows name `spec::*`
 * tools and `waw-spec-*` books. With the module off those do not exist, so a
 * plan built from it would tell the model to call missing tools and read missing
 * books. This is the pre-spec six-step shape, with the same stages, so the
 * summary, stage books and pursuit rules need no special case.
 */
export const PLAIN_FEATURE_TEMPLATE: TemplateRow[] = [
  { scaffoldStep: 'clarify-scope', title: '明确目标、非目标、验收标准', stage: 'locate' },
  { scaffoldStep: 'blast-radius', title: '影响面（谁依赖、改哪些层）', stage: 'locate' },
  { scaffoldStep: 'write-plan', title: '分步实现计划（每步可验证）', stage: 'locate' },
  { scaffoldStep: 'implement', title: '按计划实现', stage: 'implement' },
  { scaffoldStep: 'test-verify', title: '测试与手动验收', stage: 'verify' },
  { scaffoldStep: 'docs-sync', title: '同步规范/README（若决策变更）', stage: 'verify' },
]

export function inferPlanKind(objective: string): PlanKind {
  const o = objective.toLowerCase()
  if (/bug|fix|报错|故障|排障|reproduce|error/.test(o)) return 'problem'
  if (/新项目|从零|scaffold|初始化项目|create project|新建/.test(o)) return 'project'
  return 'feature'
}

/**
 * The whole plan for a small, reversible change: decide what "done" means, make
 * the change, prove it. No spec-kit, no artifact documents, no template rows
 * that do not apply.
 */
export const QUICK_TEMPLATE: TemplateRow[] = [
  { scaffoldStep: 'frame', title: '定形：范围、落点与验收证据', stage: 'locate' },
  { scaffoldStep: 'change', title: '实施最小改动，改完立刻验证', stage: 'implement' },
  { scaffoldStep: 'verify', title: '用真实入口复核并留下证据', stage: 'verify' },
]

/**
 * Rows a deep plan adds to the kind template.
 *
 * `blast-radius` goes after the last locate row (impact is decided before any
 * code); observability goes after the last implement row; rollback goes just
 * before the last verify row. Each stays inside its stage, so the plan still
 * moves strictly locate → implement → verify.
 */
export const DEEP_ROWS = {
  blastRadius: {
    scaffoldStep: 'blast-radius',
    title: '影响面：调用方、协议、数据与发布路径',
    stage: 'locate',
  },
  observability: {
    scaffoldStep: 'observability',
    title: '观测：上线后看哪些日志/指标，怎样算成功',
    stage: 'implement',
  },
  rollback: {
    scaffoldStep: 'rollback',
    title: '回滚/降级：触发条件、步骤与验证',
    stage: 'verify',
  },
} satisfies Record<string, TemplateRow>

export function templateFor(
  kind: PlanKind,
  weight: PlanWeight,
  specEnabled: boolean,
): TemplateRow[] {
  if (weight === 'quick') return QUICK_TEMPLATE.map((row) => ({ ...row }))
  const base = kind === 'feature' && !specEnabled ? PLAIN_FEATURE_TEMPLATE : PLAN_TEMPLATES[kind]
  const rows = base.map((row) => ({ ...row }))
  if (weight !== 'deep') return rows
  // A template may already carry a deep row (the plain feature template has
  // `blast-radius`); inserting a second "影响面" would ask the model to do the
  // same work twice. Presence is checked by scaffold step, not title.
  const has = (step: string): boolean => rows.some((row) => row.scaffoldStep === step)
  const add = (row: TemplateRow, stage: PlanStage, at: 'after' | 'before'): void => {
    if (has(row.scaffoldStep)) return
    const index = rows.map((r) => r.stage).lastIndexOf(stage)
    if (index < 0) return
    rows.splice(at === 'after' ? index + 1 : index, 0, { ...row })
  }
  // Observability is implementation work: decide what proves it works in the
  // real environment before verification starts. Rollback is the last thing
  // before final acceptance. Keeping each insert inside its stage means the
  // plan still moves strictly locate → implement → verify.
  add(DEEP_ROWS.blastRadius, 'locate', 'after')
  add(DEEP_ROWS.observability, 'implement', 'after')
  add(DEEP_ROWS.rollback, 'verify', 'before')
  return rows
}

/** The starting todos for a new plan. Deterministic apart from the ids. */
export function buildTemplateTodos(
  kind: PlanKind,
  weight: PlanWeight,
  specEnabled: boolean,
): PlanTodo[] {
  return templateFor(kind, weight, specEnabled).map((row, index) => {
    const order = index + 1
    return {
      id: `t${order}`,
      order,
      title: row.title,
      mustComplete: true,
      status: index === 0 ? 'in_progress' : 'pending',
      scaffoldStep: row.scaffoldStep,
      detailAnchor: slugify(`${order}-${row.title}`),
      stage: row.stage,
    }
  })
}
