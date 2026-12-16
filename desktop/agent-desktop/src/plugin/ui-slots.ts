/**
 * Every stable UI region a plugin may replace, wrap, hide, or decorate.
 *
 * The ids are the contract's vocabulary: they are the ONLY names a plugin
 * needs in order to own the shell's appearance and structure. Adding a slot is
 * additive; renaming one is a breaking change (bump the doc, keep an alias).
 *
 * `api.ui.slots()` returns this list so a plugin (or its settings screen) can
 * discover what is available without reading the source.
 */
export const UI_SLOT_IDS = [
  // App frame
  'app',
  'app.body',

  // Window title bar (default chrome is Tauri-only; the slot exists in both)
  'titlebar',
  'titlebar.title',
  'titlebar.controls',

  // Standard-mode left rail
  'sidebar',
  'sidebar.mark',
  'sidebar.plugin-slot',
  'sidebar.actions',
  'sidebar.sessions',
  'sidebar.arrange',
  'sidebar.project',
  'sidebar.session',
  'sidebar.timeline',
  'sidebar.timeline.node',
  'sidebar.item-actions',
  'sidebar.mode-dock',

  // Focus mode left pane
  'focus.sidebar',
  'focus.aurora',
  'focus.head',
  'focus.mark',
  'focus.title',
  'focus.log',
  'focus.slot',
  'focus.tasks',
  'focus.composer',
  'focus.hints',
  'focus.mode-dock',

  // Chat surface
  'chat',
  'chat.background',
  'chat.thread',
  'chat.thread-head',
  'chat.context',
  'chat.goal',
  'chat.plan',
  'chat.tasks',
  // 标准模式右侧的任务分栏（打开时才有内容）
  'chat.side-pane',
  /* 内置浏览器的侧栏实例（BrowserPane 只在浏览器页签下渲染） */
  'chat.side-pane.browser',
  /* GitHub 生态发现的侧栏实例 */
  'chat.side-pane.github-discover',
  'chat.log',
  'chat.jump',
  'chat.run-status',
  'chat.composer',
  'chat.composer.ask',
  'chat.composer.pickers',
  'chat.slash-suggest',
  'chat.reasoning-picker',
  'chat.model-picker',

  // One entry / block in the transcript
  'transcript.user',
  'transcript.task-notice',
  'transcript.response',
  'transcript.file-change',
  'response',
  'response.tools',
  'response.thinking',
  'response.compaction',
  'response.changes',
  'response.notice',
  'response.body',
  'response.markdown',
  'tool.batch',
  'tool.row',
  /* 子代理卡（cmd::subagent）：一次派发 N 个子 agent 的结构化结果 */
  'tool.subagent',
  /* 工作流进度卡（workflow::run / explore）：聊天内跟随 run 的 done/total */
  'tool.workflow-run',
  'thinking.block',
  'thinking.batch',

  // Focus-mode right stage
  'stage',
  'stage.tabs',
  'stage.surface',
  /* 专注模式的概览主页（项目架构与工作区状态） */
  'stage.overview',
  'stage.diff',
  'stage.console',
  'stage.tasks',
  /* 内置浏览器的专注页实例 */
  'stage.browser',
  /* GitHub 生态发现的专注页实例 */
  'stage.github-discover',

  // Modals and overlays
  'dialogs',
  'dialog.hitl',
  'dialog.open',
  'dialog.create',
  'dialog.tree',
  'dialog.model',
  'dialog.remote',
  'dialog.snapshot',
  'dialog.restore',
  'dialog.folder-browser',
  /* 斜杠命令帮助面板（/help） */
  'dialog.help',
  'background-tasks',
  'settings',
  'settings.head',
  'settings.nav',
  'settings.nav.item',
  'settings.content',
  'settings.general',
  'settings.typography',
  'settings.models',
  'settings.modules',
  'settings.workflows',
  'settings.netdisk',
  'settings.keybindings',
  'settings.tools',
  'settings.builtin-skills',
  'settings.permissions',
  'settings.plugins',
  'settings.plugin-section',
  'settings.about',
  'settings.field',
  'palette',
  'plugin.overlays',
] as const

export type KnownUiSlot = (typeof UI_SLOT_IDS)[number]

const KNOWN = new Set<string>(UI_SLOT_IDS)

export function isKnownUiSlot(id: string): id is KnownUiSlot {
  return KNOWN.has(id)
}
