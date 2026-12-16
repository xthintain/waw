import type { DesignNode, DesignTree } from '@waw/shared-types'
import type { TuiTimelineNode, TuiTreeMergePlan } from './agent/tui-types'
import { deriveSyncVitals, type SyncVitals } from './lib/tree-vitals-status'
import { demoNoticeMessages } from './fixtures-notice'
import type { Project, Session, Step } from './types'

const now = Date.now()

export function makeProject(
  input: Pick<Project, 'name' | 'kind' | 'location'> & { id?: string },
): Project {
  return {
    id: input.id ?? crypto.randomUUID(),
    name: input.name,
    kind: input.kind,
    location: input.location,
    pinned: false,
    archived: false,
    createdAt: Date.now(),
  }
}

export const PROJECTS: Project[] = [
  makeProject({
    id: 'demo',
    name: '示例项目',
    kind: 'local',
    location: '/tmp/demo',
  }),
]

/**
 * Demo timeline for the node-tree workspace when no host is attached.
 *
 * Shaped like a real one — a trunk, a Git branch fork, a manual fork from an
 * older node — so the lane geometry, the fork confirm and the detail panel can
 * be checked in a plain browser (`VITE_DESKTOP_DEMO=1 pnpm dev`).
 */
export const DEMO_TREE_NODES: TuiTimelineNode[] = [
  {
    id: 'demo-n1',
    branch: 'main',
    seq: 1,
    message: '工程树初始化 · 首次快照',
    timeMs: now - 5 * 3_600_000,
    kind: 'native',
    restorable: true,
    sessionId: 's1',
    gitSha: 'a1c9f00d1e2b3c4d',
  },
  {
    id: 'demo-n2',
    parentId: 'demo-n1',
    branch: 'main',
    seq: 2,
    message: '补上登录表单的校验',
    timeMs: now - 3 * 3_600_000,
    kind: 'native',
    restorable: true,
    sessionId: 's2',
    gitSha: 'b2d0a11e2f3c4d5e',
  },
  {
    id: 'demo-n3',
    parentId: 'demo-n1',
    branch: 'feature/settings',
    seq: 1,
    message: 'Git 分支 feature/settings 从 a1c9f00d 分叉',
    timeMs: now - 2 * 3_600_000,
    kind: 'native',
    restorable: true,
    sessionId: null,
    gitSha: 'a1c9f00d1e2b3c4d',
    forkedFrom: { id: 'demo-n1', branch: 'main' },
  },
  {
    id: 'demo-n4',
    parentId: 'demo-n3',
    branch: 'feature/settings',
    seq: 2,
    message: '设置页拆成三段',
    timeMs: now - 70 * 60_000,
    kind: 'native',
    restorable: true,
    sessionId: null,
    gitSha: 'c3e1b22f3a4d5e6f',
  },
  {
    id: 'demo-n5',
    parentId: 'demo-n2',
    branch: 'main',
    seq: 3,
    message: '发布前清理',
    timeMs: now - 12 * 60_000,
    kind: 'native',
    restorable: true,
    sessionId: null,
    gitSha: 'd4f2c33a4b5e6f70',
  },
  {
    id: 'demo-n6',
    parentId: 'demo-n5',
    branch: 'main',
    seq: 4,
    message: '合并 feature/settings → main',
    timeMs: now - 4 * 60_000,
    kind: 'native',
    restorable: true,
    sessionId: null,
    mergeSources: ['demo-n4'],
  },
]

/** Per-node demo changes, so the workbench sections have real geometry. */
export const DEMO_TREE_CHANGES: Record<
  string,
  {
    files: Array<{
      path: string
      status: 'added' | 'modified' | 'deleted'
      additions?: number
      deletions?: number
    }>
    additions: number
    deletions: number
  }
> = {
  'demo-n4': {
    files: [
      { path: 'web/src/pages/settings/Appearance.tsx', status: 'added', additions: 42 },
      {
        path: 'web/src/pages/settings/Account.tsx',
        status: 'modified',
        additions: 18,
        deletions: 9,
      },
      { path: 'web/src/pages/settings/index.tsx', status: 'modified', additions: 6, deletions: 2 },
    ],
    additions: 66,
    deletions: 11,
  },
  'demo-n5': {
    files: [
      { path: 'web/src/pages/settings/index.tsx', status: 'modified', additions: 9, deletions: 3 },
      { path: 'web/src/lib/settings.ts', status: 'modified', additions: 4, deletions: 1 },
    ],
    additions: 13,
    deletions: 4,
  },
  'demo-n6': {
    files: [
      { path: 'web/src/pages/settings/Appearance.tsx', status: 'added', additions: 42 },
      {
        path: 'web/src/pages/settings/Account.tsx',
        status: 'modified',
        additions: 18,
        deletions: 9,
      },
      { path: 'web/src/pages/settings/index.tsx', status: 'modified', additions: 14, deletions: 4 },
      { path: 'web/src/lib/settings.ts', status: 'modified', additions: 4, deletions: 1 },
    ],
    additions: 78,
    deletions: 14,
  },
}

/** What merging the settings branch into the demo HEAD would do. */
export const DEMO_TREE_MERGE_PLAN: TuiTreeMergePlan = {
  ok: true,
  ours: 'demo-n5',
  theirs: 'demo-n4',
  baseId: 'demo-n1',
  relation: 'diverged',
  files: [
    { path: 'web/src/pages/settings/Appearance.tsx', status: 'added', additions: 42 },
    { path: 'web/src/pages/settings/Account.tsx', status: 'modified', additions: 18, deletions: 9 },
    { path: 'web/src/pages/settings/index.tsx', status: 'modified', additions: 12, deletions: 6 },
    { path: 'web/src/lib/settings.ts', status: 'modified', additions: 4, deletions: 1 },
  ],
  conflicts: 0,
  additions: 76,
  deletions: 16,
}

/**
 * Demo netdisk reading for the vitals rail: a three-deep queue whose oldest
 * row keeps failing on HTTP 403. The retry window follows the host's real
 * backoff (2^(attempt-1) s), so the countdown arc shrinks the way it does in
 * production instead of sitting full and dropping at the last second.
 */
export function demoSyncVitals(now: number): SyncVitals {
  const attempt = 3 + (Math.floor(now / 8_000) % 3)
  const window = Math.min(128, 2 ** (attempt - 1)) * 1_000
  return deriveSyncVitals(
    {
      ok: true,
      available: true,
      hasApp: true,
      token: { valid: true },
      sync: {
        pending: 3,
        reason: 'pending_flush',
        project: { bound: true, name: '示例项目' },
        syncDiagnostic: { message: 'HTTP 403 · 网盘拒绝写入', errorKind: 'http', httpStatus: 403 },
        syncAttempt: attempt,
        syncNextRetryMs: now + (window - (now % window)),
        syncCommitId: 'd4f2c33a4b5e6f70',
      },
    },
    now,
  )
}

export function emptySession(
  projectId: string,
  title = '新会话',
  id?: string,
  modelId: string | null = null,
): Session {
  const createdAt = Date.now()
  return {
    id: id ?? crypto.randomUUID(),
    projectId,
    title,
    createdAt,
    updatedAt: createdAt,
    pinned: false,
    archived: false,
    messages: [],
    bodyLoaded: true,
    modelId,
    avgTokPerSec: null,
    slot: null,
    streamText: '',
    streamFading: false,
    readySurfaces: [],
    activeSurface: null,
    surfacePinned: false,
    draft: '',
  }
}

function seedSession(
  projectId: string,
  title: string,
  opts: { updatedAt: number; pinned?: boolean; archived?: boolean },
): Session {
  return {
    ...emptySession(projectId, title),
    createdAt: opts.updatedAt - 3_600_000,
    updatedAt: opts.updatedAt,
    pinned: opts.pinned ?? false,
    archived: opts.archived ?? false,
  }
}

/**
 * Demo design tree for the side pane's 「执行树」 tab.
 *
 * One of every status on the tree (done / awaiting confirmation / in progress /
 * blocked / skipped / pending), a failed verification with an issue chip, and
 * layered design documents on every node so the detail view has something real
 * to show. `f6` keeps a legacy one-line tag on purpose: old trees must still
 * read.
 */
type DemoDocItem = string | [string, string]

function demoDesignDoc(doc: {
  overview: string
  mechanism?: DemoDocItem[]
  strategy?: DemoDocItem[]
  architecture?: DemoDocItem[]
  boundary?: DemoDocItem[]
  acceptance: DemoDocItem[]
}): string {
  const sections: Array<[string, DemoDocItem[] | undefined]> = [
    ['概述', [doc.overview]],
    ['机制', doc.mechanism],
    ['策略', doc.strategy],
    ['架构', doc.architecture],
    ['边界', doc.boundary],
    ['验收', doc.acceptance],
  ]
  const line = (item: DemoDocItem) => (typeof item === 'string' ? item : `- ${item[0]}：${item[1]}`)
  return sections
    .filter((entry): entry is [string, DemoDocItem[]] => Boolean(entry[1]?.length))
    .map(([title, items]) => `## ${title}\n${items.map(line).join('\n')}`)
    .join('\n\n')
}

function designNode(
  id: string,
  parentId: string | null,
  kind: DesignNode['kind'],
  title: string,
  tag: string,
  status: DesignNode['status'],
  order: number,
  note?: string,
  dependsOn?: string[],
): DesignNode {
  return {
    id,
    parentId,
    kind,
    title,
    tag,
    status,
    order,
    ...(dependsOn?.length ? { dependsOn } : {}),
    ...(note ? { note } : {}),
    ...(status === 'done' ? { confirmedAt: new Date(now - 3_600_000).toISOString() } : {}),
    createdAt: new Date(now - 7_200_000).toISOString(),
    updatedAt: new Date(now - 600_000).toISOString(),
  }
}

export const DEMO_DESIGN_TREE: DesignTree = {
  id: 'demo-design',
  sessionId: 'demo',
  title: '示例项目 · 会话侧栏改版',
  objective: '把会话接入与右侧设计展示做成可确认、可验证的一条链路',
  status: 'active',
  currentNodeId: 'd-f2',
  revision: 5,
  createdAt: new Date(now - 7_200_000).toISOString(),
  updatedAt: new Date(now - 600_000).toISOString(),
  verification: {
    status: 'failed',
    at: new Date(now - 1_800_000).toISOString(),
    revision: 5,
    runId: 'demo-run-verify',
    checked: 3,
    issues: [
      {
        nodeId: 'd-f5',
        code: 'not_implemented',
        message: '设置项：模块开关尚未接入设置面板',
      },
    ],
  },
  nodes: [
    designNode(
      'd-m1',
      null,
      'module',
      '核心',
      demoDesignDoc({
        overview: '会话、执行树与流式输出合成一条可确认、可验证的实现链路。',
        mechanism: [
          ['分支推进', '一次只推进一个分支，currentNodeId 唯一，下一节点由模型选定。'],
          [
            '模型确认',
            '模型把节点推到 awaiting_confirmation，自检后 confirm_node 置 done；副栏可打回。',
          ],
          ['逐层下钻', '模块 → 功能 → 能力/描述，每层都带自己的分层设计文档。'],
        ],
        strategy: [
          ['树是权威', '计划与确认都落在 .waw/design/<sessionId>.json，聊天里不重复贴树。'],
          ['改动即重做', '已确认或待确认节点的计划被修改时退回 pending，避免拿旧确认覆盖新计划。'],
        ],
        architecture: [
          ['宿主', 'tui/src/plugins/design-tree：规则、落盘与 design_tree_updated 广播。'],
          ['桌面', '副栏「执行树」页签订阅同一事件，文本树与详细设计都在这里。'],
        ],
        boundary: [['专注模式', '没有副栏；树与确认状态保留，回标准模式即恢复。']],
        acceptance: [
          ['实时', '一轮对话内树随模型推进更新，当前节点自动居中。'],
          ['恢复', '刷新或重连后当前节点与确认状态不丢。'],
        ],
      }),
      'pending',
      0,
    ),
    designNode(
      'd-f1',
      'd-m1',
      'feature',
      '会话接入',
      demoDesignDoc({
        overview: '建立 SSE 连接，首连取快照，断线后对齐会话状态。',
        mechanism: [
          [
            '首连快照',
            '连接后先收 plan / goal / report / suggestions 与执行树，之后才是增量事件。',
          ],
          ['断线重连', 'sync 补发 memory_sync、activeRun 与半截消息，前端据此重建。'],
          ['按会话归属', '事件自带 sessionId，切走的会话也照常更新自己的状态。'],
        ],
        strategy: [
          ['先订阅再连接', '订阅晚于连接会把整份快照丢给零个监听者。'],
          ['服务端为准', '重连后本地临时态由快照覆盖，不保留猜测。'],
        ],
        architecture: [['传输', 'tui/src/host/http-host.ts 的 SSE；桌面侧 tui-host-transport。']],
        boundary: [['宿主重启', '未完成的 run 不自动恢复，只保留落盘内容。']],
        acceptance: [
          ['重连', '断网 30s 后重连，历史不缺、不重复。'],
          ['首连', '首次连接就能看到当前执行树。'],
        ],
      }),
      'done',
      0,
    ),
    designNode(
      'd-f2',
      'd-m1',
      'feature',
      '执行树展示',
      demoDesignDoc({
        overview: '把执行树放进右侧副栏，以文本树呈现，点节点进入详细设计。',
        mechanism: [
          ['文本树', 'DFS 排序，├─ / └─ 与竖线引导表达层级，整行等宽，标题不被缩进挤碎。'],
          [
            '状态字形',
            '✓ 已确认、◆ 待确认、● 进行中、✕ 受阻、○ 未开始、– 跳过；当前行带左侧强调边。',
          ],
          ['自动跟随', 'currentNodeId 变化时把该行滚到中间并闪一次；用户点开的节点不被抢走。'],
          ['页签', '「执行树 / 任务与汇报」按会话记住选择，没有选择时打开有树的那一页。'],
        ],
        strategy: [
          ['树只读展示', '结构由模型维护，树里不提供加/删/移动，用户只确认与编辑计划。'],
          ['点行即下钻', '一行进入整栏详细设计，返回时回到原行，不丢阅读位置。'],
        ],
        architecture: [
          ['行构建', 'lib/design-tree-text.ts（纯函数，带 guide / prefix / depth）。'],
          ['页签状态', 'agent/pane-tab-store.ts，localStorage 按会话分键。'],
          ['展示', 'main/DesignTreePane.tsx + styles/design-tree.css。'],
        ],
        boundary: [['极深树', '窄栏里标题会截断，完整内容在详细设计里看。']],
        acceptance: [
          ['跟随', '模型推进时当前节点自动居中，点击其他节点不被拉回。'],
          ['几何', '960 与 1440 宽度下不横向溢出，长标题省略而不撑破副栏。'],
          ['页签', '切换会话回到各自的页签选择。'],
        ],
      }),
      'in_progress',
      1,
    ),
    designNode(
      'd-c1',
      'd-f2',
      'capability',
      '文本树',
      demoDesignDoc({
        overview: '用 tree(1) 的写法渲染节点，层级一眼可读。',
        mechanism: [
          ['DFS 顺序', '兄弟节点按 order 排序，父节点紧接在自己的子树之前。'],
          ['引导线', 'guide 累积祖先的竖线，prefix 给当前层 ├─ / └─；根节点两者都为空。'],
        ],
        strategy: [['只靠文本', '层级由引导线与等宽字体表达，不再叠卡片或连接线。']],
        architecture: [
          ['落点', 'lib/design-tree-text.ts，DesignTextRow 带 node / guide / prefix / depth。'],
        ],
        acceptance: [['顺序', 'DFS 顺序、引导线与深度与单测一致。']],
      }),
      'done',
      0,
    ),
    designNode(
      'd-c2',
      'd-f2',
      'capability',
      '完成确认',
      demoDesignDoc({
        overview: '模型完成节点后自检并确认，确认后节点变绿并计入进度；用户可在副栏打回。',
        mechanism: [
          [
            '模型只推到待确认',
            'complete_node 写 awaiting_confirmation，并附 note 说明做了什么、证据在哪。',
          ],
          [
            '模型自检确认',
            '按 tag 验收项核对后调用 confirm_node，把节点置 done 并写 confirmedAt；支持批量。',
          ],
          ['用户打回', '打回回到 in_progress，并把原因写进 note。'],
          ['按 id 批量', '确认带 nodeIds，只作用于给定节点，不误伤其他分支。'],
        ],
        strategy: [
          ['确认权在模型', '完成与自检由模型负责；用户保留打回，看到问题可直接退回。'],
          ['打回原因回喂', '模型下一轮能读到「为什么被打回」，而不是重新猜。'],
        ],
        architecture: [
          ['宿主', '模型工具 cmd::design::confirm_node；面板打回走 POST /design-tree/reject。'],
          ['桌面', 'tuiDesignTreeReject，返回整棵树后按 revision 收敛。'],
        ],
        boundary: [
          ['树已结束', 'status 不是 active 时打回不可用。'],
          ['旧计划', '确认前改了计划，节点会退回 pending。'],
        ],
        acceptance: [
          ['确认', '模型确认后计数与颜色立即更新，模式坞角标减少。'],
          ['打回', '节点回到进行中并带原因，模型按原因继续。'],
        ],
      }),
      'awaiting_confirmation',
      1,
      '已实现确认/打回路由，单测覆盖；未在真实宿主上验证。',
    ),
    designNode(
      'd-c3',
      'd-f2',
      'capability',
      '详细设计',
      demoDesignDoc({
        overview: '点节点进入该节点的完整设计，而不是只看一行计划。',
        mechanism: [
          [
            '分层解析',
            'tag 按 ## 概述 / 机制 / 策略 / 架构 / 边界 / 验收 切节，条目按「名字：说明」拆开。',
          ],
          ['旧文本兜底', '没有小标题的 tag 整段落在「设计」一节，历史树不丢内容。'],
          ['就地编辑', '编辑器从规范文本开始，保存写回宿主；保存后重新解析展示。'],
        ],
        strategy: [
          ['展示不改写', '解析只发生在展示层，原文保留，避免一打开就产生 diff。'],
          ['编辑才规范化', '用户保存时才生成「## 节 / - 名字：说明」的统一格式。'],
        ],
        architecture: [
          ['解析', 'lib/design-tree-doc.ts（parse / serialize / edit 起始文本）。'],
          ['写回', 'POST /design-tree/update → service.updateNode。'],
        ],
        boundary: [['改计划', '已确认或待确认节点的文档被修改会退回 pending，需重新实现与确认。']],
        acceptance: [
          ['分节', '六层文档正确分节，条目名与说明分开显示。'],
          ['往返', '保存后重新打开内容一致；旧自由文本仍可读。'],
        ],
      }),
      'pending',
      2,
      undefined,
      ['d-c1'],
    ),
    designNode(
      'd-c9',
      'd-f2',
      'description',
      '验证进度',
      demoDesignDoc({
        overview: '完整性验证进行时，在概览行显示同一工作流 run 的进度。',
        mechanism: [
          ['复用 run', '按 verification.runId 从 side-pane-store 取同一个 run，不另开进度通道。'],
          ['结束切换', 'run 结束后显示验证结论；结论 revision 落后于树时提示需重新验证。'],
        ],
        strategy: [['一份数据', '验证进度与任务页签读同一份 run，两边不会讲两个故事。']],
        architecture: [['落点', 'main/DesignTreePane.tsx + agent/side-pane-store.ts。']],
        acceptance: [
          ['运行中', '概览行显示 n/m，并随 run 推进更新。'],
          ['结束', '切换为通过 / 未通过与问题数。'],
        ],
      }),
      'pending',
      3,
      undefined,
      ['d-c1', 'd-c2'],
    ),
    designNode(
      'd-f3',
      'd-m1',
      'feature',
      '流式输出',
      demoDesignDoc({
        overview: 'token 合并、中断与断线续跑。',
        mechanism: [
          ['50ms 合并', '同 requestId 的连续 token / thinking 合并成一帧再推送。'],
          [
            '中断即取消',
            'interrupt 按 requestId abort 对应 AbortController，生成器在下一个 yield 退出。',
          ],
          ['断线不杀 run', '只卸下推送 socket，run 后台继续，重连 sync 对齐。'],
        ],
        strategy: [
          ['token 不丢', 'thinking 可合并或丢弃，正文增量只合并、不丢字。'],
          ['保留半截', '中断时保留已生成内容并标 interrupted，不丢上下文。'],
        ],
        architecture: [['落点', 'api/token-coalesce.ts 分桶；agent-runner 每轮检查 signal。']],
        boundary: [['工具执行中', '等当前工具退出后停止，不强杀子进程。']],
        acceptance: [
          ['中断', '中断后 200ms 内停止推送 token。'],
          ['重连', '消息不重复、不缺失。'],
        ],
      }),
      'pending',
      2,
    ),
    designNode(
      'd-f4',
      'd-m1',
      'feature',
      '工具审批 HITL',
      demoDesignDoc({
        overview: '危险工具调用先停下来给用户审阅：批准才执行，拒绝则把结果回喂模型。',
        mechanism: [
          [
            'HITL 用户审阅阻塞',
            '工具调用命中审批规则时，run 停在 pendingHitl，不再流式输出；批准才执行，拒绝则把「用户拒绝」回喂模型。',
          ],
          [
            '一次性解锁',
            'hitl_response 携带 requestId + toolCallId，只解锁对应审批，不误伤并行 run。',
          ],
          ['断线保留', 'pendingHitl 挂在 run 状态上，WS 断开不丢；重连 sync 后前端重新弹出审批。'],
        ],
        strategy: [
          ['只拦危险操作', 'shell 的 rm -rf、写系统目录、部署与提权命令；普通读写直接执行。'],
          ['超时按拒绝', '默认 10 分钟无响应按拒绝处理，避免 run 永久挂起。'],
          ['会话内记忆', '「本次会话都允许」按命令前缀记在 run 内存，不落盘，重启失效。'],
        ],
        architecture: [
          ['判定', 'business/agents/tool-approval-hitl.ts。'],
          ['状态', 'run.pendingHitl：runId、toolCallId、命令与超时计时器。'],
          ['传输', 'agent.gateway 收 hitl_response → action-queue 解锁；gateway 只转发。'],
        ],
        boundary: [
          ['同一 run', '同时只挂一个待审批工具，后续工具排队。'],
          ['审批期间断线', '计时继续，超时仍按拒绝。'],
          ['进程重启', '未决审批丢失，run 标记失败并告知用户。'],
        ],
        acceptance: [
          ['拒绝', '模型收到明确结果并改方案，不重复尝试同一命令。'],
          ['重连', '审批不重复弹出、不丢。'],
        ],
      }),
      'pending',
      3,
    ),
    designNode(
      'd-c4',
      'd-f4',
      'capability',
      '用户审阅阻塞',
      demoDesignDoc({
        overview: '命中审批规则时暂停 run，等用户批准或拒绝。',
        mechanism: [
          ['停在审批点', '工具调用进入 pendingHitl，执行器不前进，聊天里出现审批卡。'],
          ['一个决定', '批准后工具执行一次；拒绝后把「用户拒绝」作为工具结果回喂模型。'],
        ],
        strategy: [
          ['审批只出现一次', '同一工具调用不重复堆卡；重连只恢复那一个待审批。'],
          ['精确解锁', 'requestId + toolCallId 一起校验，并行 run 不会被误放行。'],
        ],
        architecture: [['落点', 'shared/run-shell + tool-approval-hitl；审批状态挂在 run 上。']],
        acceptance: [
          ['批准前', '没有任何工具输出。'],
          ['批准后', '命令只执行一次，审批卡收起。'],
        ],
      }),
      'pending',
      0,
    ),
    designNode(
      'd-c5',
      'd-f4',
      'capability',
      '超时按拒绝',
      demoDesignDoc({
        overview: '审批挂起超过时限就按拒绝解锁，run 不会永久等下去。',
        mechanism: [
          ['计时器', '挂起时启动 10 分钟计时，到点写入拒绝结果并继续 run。'],
          ['重连不重置', '计时挂在 run 上，重连只重新展示审批。'],
        ],
        strategy: [['不给无限等待', '模型收到拒绝结果后自行改方案。']],
        boundary: [['进程重启', '未决审批丢失，run 标记失败。']],
        acceptance: [['超时', 'run 在 1s 内继续，并提示已按拒绝处理。']],
      }),
      'pending',
      1,
    ),
    designNode(
      'd-f5',
      'd-m1',
      'feature',
      '设置项',
      demoDesignDoc({
        overview: '执行树模块与工具模块的开关，以及树内的聚焦偏好。',
        mechanism: [
          ['开关落状态', '设置面板写宿主 app_state，宿主与前端各读自己的键。'],
          ['默认全开', '缺省时模块与页签都出现，关闭后才消失。'],
        ],
        strategy: [
          ['开关即契约', '关闭模块后下一次对话不再广告对应工具，而不是只在界面上藏起来。'],
        ],
        architecture: [['落点', '设置 → 通用；读取在宿主 tools 装配与副栏页签判断。']],
        boundary: [['前置', '需要先完成设置面板分节改造，否则开关没有落点。']],
        acceptance: [['关闭', '关闭模块后工具与页签一起消失，重开即恢复。']],
      }),
      'blocked',
      4,
      '等待设置面板改造',
    ),
    designNode(
      'd-f6',
      'd-m1',
      'feature',
      '文档',
      '方法书与工具 usage；验收：open 返回前置方法书。',
      'skipped',
      5,
    ),
    designNode(
      'd-m2',
      null,
      'module',
      '运维',
      demoDesignDoc({
        overview: '部署、监控与失败回滚。',
        mechanism: [
          [
            'systemd user',
            'waw.target 汇总 postgres / auth / agent / gateway 四个单元，登录即起。',
          ],
          ['单端口入口', 'gateway :3000 同时提供 SPA、/api 与 /agent WS。'],
        ],
        strategy: [
          ['不自动部署', '只在明确要求时执行；重启会断 WS，完成后刷新页面。'],
          ['路径可重写', '部署脚本只改 Node 路径与 PG ExecStart。'],
        ],
        architecture: [
          ['落点', 'infra/systemd/*.service + scripts/deploy-local-domain*.sh；日志走 journal。'],
        ],
        boundary: [['仓库搬家', '需同步改 unit 并 daemon-reload。']],
        acceptance: [['重启', '健康检查三服务 + 首页全绿。']],
      }),
      'pending',
      1,
    ),
    designNode(
      'd-f7',
      'd-m2',
      'feature',
      '部署',
      demoDesignDoc({
        overview: 'waw.target 编排四个服务，崩溃后自动拉起。',
        mechanism: [
          ['target 编排', 'waw.target Wants 四个服务，stop / restart 一起生效。'],
          ['失败重启', 'Restart=on-failure，崩溃后自动拉起。'],
        ],
        strategy: [['无 root', '全部 user 单元，PG 用嵌入式二进制。']],
        acceptance: [['恢复', 'kill 任一 dist 进程后 5s 内恢复。']],
      }),
      'pending',
      0,
    ),
    designNode(
      'd-f8',
      'd-m2',
      'feature',
      '监控',
      demoDesignDoc({
        overview: '回合耗时与工具数落盘，排查时能还原一次请求。',
        mechanism: [
          ['结构化日志', '各服务共用 @waw/logger，request id 贯穿 HTTP / WS。'],
          ['回合记账', 'run 结束写耗时与工具计数，随会话保存。'],
        ],
        strategy: [['字段优先', '关键事件打字段，不打拼接字符串。']],
        acceptance: [['还原', '用 request id 能串起一次请求的三服务日志。']],
      }),
      'pending',
      1,
    ),
  ],
}

const NOTICE_DEMO_SESSION: Session = {
  ...seedSession('demo', '提示与错误卡片演示', { updatedAt: now - 60_000 }),
  messages: demoNoticeMessages(now),
}

export const SESSIONS: Session[] = [
  seedSession('demo', '整理侧栏会话', { updatedAt: now - 120_000 }),
  NOTICE_DEMO_SESSION,
  seedSession('demo', '新会话', { updatedAt: now - 3_600_000 }),
  seedSession('demo', '旧讨论', { updatedAt: now - 3 * 86_400_000, archived: true }),
]

/** A real unified diff, so the demo's code-changes pane parses it like live data. */
const DEMO_PATCH = `--- a/web/src/sidebar/session-list.tsx
+++ b/web/src/sidebar/session-list.tsx
@@ -18,10 +18,10 @@ export function SessionList({ sessions }: Props) {
   const visible = sessions
     .filter((session) => !session.archived)
     .filter((session) => session.projectId === projectId)
-    .sort((a, b) => b.updatedAt - a.updatedAt)
+    .sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title))

   if (visible.length === 0) {
-    return <EmptyHint text="还没有会话" />
+    return <EmptyHint text="这个项目还没有会话" />
   }
`

const json = (value: unknown): string => JSON.stringify(value, null, 2)

/**
 * Demo replay for the six structured result views (Phase 1/C2).
 *
 * No host means no real tool output, so the cards would otherwise only be
 * verified against hand-written unit fixtures. Sending「结果视图」in the demo
 * session replays one call per family (plus a raw failure), which is what the
 * geometry check at 1440×860 / 960×600 drives.
 */
const RESULT_SHAPE_STEPS: Step[] = [
  {
    type: 'tool',
    name: 'shell::exec',
    description: '跑一遍侧栏相关测试',
    args: 'pnpm -C web test -- sidebar',
    result: json({
      command: 'pnpm -C web test -- sidebar',
      exitCode: 0,
      stdout:
        '✓ test/session-list.test.tsx (24 tests)\n  ✓ sorts by updatedAt (12 ms)\n  ✓ falls back to title (3 ms)\n\nTest Files  1 passed (1)\n     Tests  24 passed (24)\n',
      stderr: '(node:12345) ExperimentalWarning: Type Stripping is an experimental feature\n',
    }),
  },
  {
    type: 'tool',
    name: 'web::search',
    description: '查一下 litegraph 的节点契约',
    args: 'query: litegraph INPUT_TYPES',
    result: json({
      query: 'litegraph INPUT_TYPES',
      count: 2,
      results: [
        {
          title: 'ComfyUI node definitions',
          url: 'https://docs.comfy.org/custom-nodes/backend/overview',
          content: 'INPUT_TYPES / RETURN_TYPES 描述节点入参与返回值，object_info 暴露整图。',
        },
        {
          title: 'litegraph.js API',
          url: 'https://github.com/jagenjo/litegraph.js',
          content: 'A graph node engine and editor for the browser.',
        },
      ],
    }),
  },
  {
    type: 'tool',
    name: 'code::syntax',
    description: '检查刚改的两个文件',
    args: 'path: tui/src/agent',
    result: json({
      ok: false,
      filesChecked: 12,
      diagnostics: [
        {
          file: 'tui/src/agent/runner.ts',
          line: 128,
          column: 7,
          severity: 'error',
          message: "Expected ';' but found '}'",
        },
        {
          file: 'tui/src/agent/runner.ts',
          line: 204,
          column: 1,
          severity: 'warning',
          message: 'Unreachable statement',
        },
      ],
    }),
  },
  {
    type: 'tool',
    name: 'plugin::install',
    description: '装一个 skill 书',
    args: 'ref: x/waw-docs',
    result: json({
      ok: true,
      id: 'waw-docs',
      name: 'waw-docs',
      kind: 'skill',
      status: 'active',
      installPath: '/home/demo/.waw/tui/skills/waw-docs',
      source: 'github',
      ref: 'x/waw-docs',
      files: ['SKILL.md', 'references/style.md'],
      description: '项目文档与风格的速查手册。',
    }),
  },
  {
    type: 'tool',
    name: 'fs::list_dir',
    description: '看一眼工作区根目录',
    args: 'path: .',
    result: json({
      path: '/home/demo/projects/web-agent',
      entries: [
        { name: 'src', isDir: true, size: 4096, modTime: '2026-11-13T07:00:00.000Z' },
        { name: 'docs', isDir: true, size: 4096, modTime: '2026-11-12T09:30:00.000Z' },
        { name: 'README.md', isDir: false, size: 1536, modTime: '2026-11-10T00:00:00.000Z' },
        {
          name: 'pnpm-lock.yaml',
          isDir: false,
          size: 546 * 1024,
          modTime: '2026-11-13T06:12:00.000Z',
        },
      ],
    }),
  },
  {
    type: 'tool',
    name: 'mem::read_graph',
    description: '回忆一下这个项目的约定',
    args: '(无参数)',
    result: json({
      entities: [
        { name: 'web-agent', entityType: 'project', observations: ['monorepo'] },
        { name: 'agent-desktop', entityType: 'project', observations: ['Tauri 壳'] },
        { name: 'xthintain', entityType: 'person', observations: ['维护者'] },
      ],
      relations: [
        { from: 'xthintain', to: 'web-agent', relationType: 'maintains' },
        { from: 'agent-desktop', to: 'web-agent', relationType: 'part-of' },
      ],
    }),
  },
  {
    type: 'tool',
    name: 'plugin::install',
    description: '装一个不存在的包（失败态）',
    args: 'ref: no-such-plugin',
    result: 'skill 目录已存在：/home/demo/.waw/tui/skills/no-such-plugin',
    status: 'error',
  },
  {
    type: 'tool',
    name: 'web::search',
    description: '搜一个不存在的关键词（空态）',
    args: 'query: zzzz-not-a-thing',
    result: json({
      query: 'zzzz-not-a-thing',
      count: 0,
      notice: '无结果，可尝试换关键词或英文',
    }),
  },
]

export function stepsForDraft(text: string): Step[] {
  // Demo-only affordance: one prompt replays every structured result view.
  if (text.includes('结果视图')) {
    return [{ type: 'user', text }, ...RESULT_SHAPE_STEPS]
  }
  return [
    { type: 'user', text },
    { type: 'task', text: '先确认要改的位置，再把结果摊到主画面。' },
    { type: 'body', text: '我按你的说法改一处，并把改动留在右侧。' },
    {
      type: 'tool',
      name: 'fs::read_file',
      description: '按刚才的说法先读一遍要改的文件',
      args: 'path: web/src/sidebar/session-list.tsx',
      result: '读取 42 行。',
      thinking:
        '改动只有一处：侧栏的会话按更新时间排。先把文件读出来，确认没有别的地方也排这个列表，再原地改，免得动到文案。',
    },
    {
      type: 'tool',
      name: 'cmd::apply_patch',
      description: '把会话列表改成按更新时间倒序',
      args: 'path: web/src/sidebar/session-list.tsx',
      result: 'updated web/src/sidebar/session-list.tsx',
      diff: DEMO_PATCH,
      thinking: '排序只看 updatedAt，降序；标题和徽标都不动。',
    },
    {
      type: 'tool',
      name: 'shell::exec',
      description: '跑一遍侧栏相关测试',
      args: 'pnpm test -- sidebar',
      result: '✓ 24 passed (24)',
    },
  ]
}

const TOOL_LABEL: Record<string, string> = {
  'fs::read_file': '读取文件',
  'cmd::apply_patch': '应用补丁',
  'shell::exec': '执行命令',
}

export function toolLabel(name: string): string {
  return TOOL_LABEL[name] ?? name
}
