/**
 * The task-chain route table — the ONE place an intent turns into a chain book.
 *
 * A plan's kind + weight says its *shape* (how many steps, how much evidence),
 * not which discipline the work belongs to: the same `feature/standard` shape
 * serves "add a feature" (deliver), "understand an existing project" (onboard)
 * and "review this diff" (verify-release). That is why the route is keyed by
 * intent and not derived from kind/weight, and why no plan summary repeats a
 * chain: the model picks the route once from this table, then the todo's
 * `skill` field drives the current stage.
 *
 * The prompt router and the `waw-playbook-*` books are both read from here —
 * adding an intent means adding a row, not editing prompt prose.
 */
import type { PlanKind, PlanWeight } from './types.js'

export const PLAYBOOK_IDS = {
  onboard: 'waw-playbook-onboard',
  diagnose: 'waw-playbook-diagnose',
  deliver: 'waw-playbook-deliver',
  deepChange: 'waw-playbook-deep-change',
  buildSpec: 'waw-playbook-build-spec',
  verifyRelease: 'waw-playbook-verify-release',
  observe: 'waw-playbook-observe',
  orchestrate: 'waw-playbook-orchestrate',
  preflightAudit: 'waw-playbook-preflight-audit',
} as const

export type PlaybookId = (typeof PLAYBOOK_IDS)[keyof typeof PLAYBOOK_IDS]

export interface TaskRoute {
  /** Stable key for `planRoute()`. */
  id: string
  /** The user's intent, as the router prompt names it. */
  intent: string
  /**
   * The plan shape this intent usually takes. Omitted where the shape is a
   * judgement the model makes from the content (all quick rows choose a kind
   * without the chain caring).
   */
  kind?: PlanKind
  weight: PlanWeight
  /** When another shape fits the same intent, the condition that picks it. */
  note?: string
  /** What to do before/at plan creation — a tool or an action, never a workflow. */
  opening: string
  /** The chain book that owns this intent. */
  playbook: PlaybookId
}

/**
 * Every route the router offers. Order is presentation order: the chains a
 * turn is most likely to be are first.
 */
export const TASK_ROUTES: readonly TaskRoute[] = [
  {
    id: 'onboard',
    intent: '接手/了解现有项目',
    kind: 'feature',
    weight: 'standard',
    note: '只读可 quick',
    opening: 'code::map structure + waw-stage-locate',
    playbook: PLAYBOOK_IDS.onboard,
  },
  {
    id: 'impact',
    intent: '改这里会影响谁 / 协议能不能动',
    kind: 'feature',
    weight: 'standard',
    note: '协议/数据用 deep',
    opening: 'code::map importers + waw-stage-locate',
    playbook: PLAYBOOK_IDS.onboard,
  },
  {
    id: 'diagnose',
    intent: '排障/修 bug/报错',
    kind: 'problem',
    weight: 'standard',
    note: '数据或发布用 deep',
    opening: '稳定复现 + waw-stage-locate',
    playbook: PLAYBOOK_IDS.diagnose,
  },
  {
    id: 'small-change',
    intent: '小改/单点',
    weight: 'quick',
    opening: 'waw-plan-frame',
    playbook: PLAYBOOK_IDS.deliver,
  },
  {
    id: 'feature',
    intent: '新功能/需求',
    kind: 'feature',
    weight: 'standard',
    opening: 'waw-stage-locate + 第一项写清验收场景',
    playbook: PLAYBOOK_IDS.deliver,
  },
  {
    id: 'new-project',
    intent: '新项目/从零建',
    kind: 'project',
    weight: 'standard',
    note: '跨层用 deep',
    opening: '先问清立意与必问项（build-spec 第一节）',
    playbook: PLAYBOOK_IDS.buildSpec,
  },
  {
    id: 'deep-change',
    intent: '协议/数据/发布/不可逆',
    weight: 'deep',
    opening: 'blast-radius / observability / rollback',
    playbook: PLAYBOOK_IDS.deepChange,
  },
  {
    id: 'research',
    intent: '调研/选型',
    kind: 'feature',
    weight: 'standard',
    note: '纯查证可 quick',
    opening: 'web::search + build-spec 第四节',
    playbook: PLAYBOOK_IDS.buildSpec,
  },
  {
    id: 'verify',
    intent: '审验/验收/上线',
    weight: 'quick',
    note: '带修复用 feature/standard，发布用 deep',
    opening: 'git diff + 真实运行',
    playbook: PLAYBOOK_IDS.verifyRelease,
  },
  {
    id: 'preflight-audit',
    intent: '规划前审计/改前扫漏洞与缺口',
    kind: 'feature',
    weight: 'standard',
    note: '只读，不修代码',
    opening: 'code::map structure/importers + 只读扫描',
    playbook: PLAYBOOK_IDS.preflightAudit,
  },
  {
    id: 'retro',
    intent: '复盘/文档/记忆/汇报',
    weight: 'quick',
    opening: 'session::search_context / mem::*',
    playbook: PLAYBOOK_IDS.observe,
  },
  {
    id: 'orchestrate',
    intent: '并行/长任务/定时/工作流/浏览器/远端/插件',
    weight: 'quick',
    note: '先定主链路',
    opening: 'cmd::subagent / cmd::task / cmd::scheduler / workflow::*',
    playbook: PLAYBOOK_IDS.orchestrate,
  },
]

/** Look up one route by id. */
export function planRoute(id: string): TaskRoute | undefined {
  return TASK_ROUTES.find((route) => route.id === id)
}

/** The plan shape a route creates, or null when the route leaves it to the turn. */
export function routeShape(route: TaskRoute): { kind?: PlanKind; weight: PlanWeight } {
  return route.kind ? { kind: route.kind, weight: route.weight } : { weight: route.weight }
}
