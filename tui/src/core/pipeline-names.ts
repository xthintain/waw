/**
 * The named pipelines, in one place.
 *
 * A pipeline is a chain a plugin may insert a stage into. The NAMES live in
 * `core/` because the core is what owns the seam — but the element types do
 * not, and deliberately so: `core/` must not import the LLM or the feed. The
 * typed bag is built in `agent/pipelines.ts`, which is allowed to know both.
 *
 * WHY NAMES ARE DECLARED HERE RATHER THAN BUILT ON DEMAND
 *
 * The bridge resolves a plugin's request against a bag keyed by string. A typo
 * would otherwise read as "this build has no such pipeline" — a silent no-op,
 * which is the worst outcome for something a plugin is trying to install. This
 * list is the single answer to "which pipelines can a plugin reach?", and the
 * help text, the parity test and the bridge all read it.
 */

/** Every pipeline a plugin may reach. Keys and values are the same string. */
export const PIPELINE_NAMES = {
  itemToBlock: 'itemToBlock',
  toolCall: 'toolCall',
  inputEnrich: 'inputEnrich',
  promptBuild: 'promptBuild',
  turnStart: 'turnStart',
  toolApproval: 'toolApproval',
  compactionPolicy: 'compactionPolicy',
  turnEnd: 'turnEnd',
  runEnd: 'runEnd',
  continuation: 'continuation',
  wakeInject: 'wakeInject',
  eventOut: 'eventOut',
} as const

export type PipelineName = (typeof PIPELINE_NAMES)[keyof typeof PIPELINE_NAMES]

/** What each seam is FOR. Kept next to the names so the two cannot drift. */
export interface PipelineDoc {
  name: PipelineName
  /** One line, for `/plugins` and the generated help. */
  note: string
}

export const PIPELINE_DOCS: readonly PipelineDoc[] = [
  {
    name: PIPELINE_NAMES.itemToBlock,
    note: 'LLM 流项 → 渲染块（可在成块前丢弃/改写，或在成块后注解）',
  },
  {
    name: PIPELINE_NAMES.toolCall,
    note: '一次工具调用：工具名 + 参数 → 结果（审批与重试已在其上游）',
  },
  {
    name: PIPELINE_NAMES.inputEnrich,
    note: '用户输入 → 补齐后的输入（可加附件、记忆、上下文片段）',
  },
  {
    name: PIPELINE_NAMES.promptBuild,
    note: '基础 system prompt + 段落 → 最终 prompt（可增删段落）',
  },
  {
    name: PIPELINE_NAMES.turnStart,
    note: '每个模型回合开始前，可向历史注入一条消息（提醒、唤醒、计划）',
  },
  {
    name: PIPELINE_NAMES.toolApproval,
    note: '工具调用 → detect / allow / deny / ask（策略在 stage 里决定）',
  },
  {
    name: PIPELINE_NAMES.compactionPolicy,
    note: '上下文用量 + 上限 → skip / soft / hard（压缩策略）',
  },
  {
    name: PIPELINE_NAMES.turnEnd,
    note: '回合结束通知（记忆写入、计划推进、标题、可观测性）',
  },
  {
    name: PIPELINE_NAMES.runEnd,
    note: '整次运行结束通知（轮数、工具数、耗时、结束原因或错误）',
  },
  {
    name: PIPELINE_NAMES.continuation,
    note: '无工具回合之后是否续跑，以及要注入什么（Goal / Pursuit / 队列）',
  },
  {
    name: PIPELINE_NAMES.wakeInject,
    note: '运行开始前注入后台唤醒消息（子 agent 完成、调度器到期）',
  },
  {
    name: PIPELINE_NAMES.eventOut,
    note: '事件出口：过滤、改写、旁路观察（return null 即丢弃该帧）',
  },
] as const

/** The names as a plain array, for tests and help text. */
export const PIPELINE_LIST: readonly PipelineName[] = PIPELINE_DOCS.map((d) => d.name)
