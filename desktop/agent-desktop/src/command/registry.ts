import type { Dispatch } from 'react'
import type { RegisteredBackground, PluginCommand } from '../plugin/registry'
import { bumpUiZoom, resetUiZoom } from '../settings/app-settings'
import { isTauriRuntime } from '../shell/isTauri'
import { toggleSidebar } from '../shell/layout-prefs'
import { UI_ZOOM_STEP } from '../settings/typography'
import { openTaskPanel } from '../agent/task-panel-store'
import type { KeybindingOverrides } from '../settings/keybindings'
import type { Action } from '../store/actions'
import type { BackgroundSelection, DialogKind, Mode, Project, Session } from '../types'
import { openNodeTreeWithBranches } from '../agent/tree-branch'
import { bootstrapProject } from '../agent/tree-bootstrap'
import { loadTree, setTreeDialogTarget } from '../agent/tree-store'
import { confirmRequest } from '../lib/dialog-request'
import { hasLocalWorkspace } from '../lib/project-kind'

export type ResolvedCommand = {
  id: string
  label: string
  group: string
  keys: string | null
  enabled: boolean
  source: 'builtin' | 'plugin'
  conflictWith?: string
  run: () => void
}

export type CommandHost = {
  mode: Mode
  dialog: DialogKind
  running: boolean
  /** Standard mode's right column (reports / tasks / schedules). */
  sidePaneOpen: boolean
  session: Session
  background: BackgroundSelection | null
  images: RegisteredBackground[]
  /** The project the open conversation belongs to; null for a stray session. */
  project: Project | null
  dispatch: Dispatch<Action>
  abort: () => void
  newSession: () => void
}

export const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta']
const MAC_LABEL: Record<string, string> = { Ctrl: '⌘', Alt: '⌥', Shift: '⇧', Meta: '⌘' }

export function parseKeys(text: string): string[] {
  return text
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
}

export function keyChips(text: string): string[] {
  const mac = isMac()
  return parseKeys(text).map((key) => {
    if (key === 'Plus') return '+'
    if (key === 'Minus') return '−'
    if (key === 'Equal') return '='
    return mac ? (MAC_LABEL[key] ?? key.toUpperCase()) : key
  })
}

export function isMac(): boolean {
  if (typeof navigator === 'undefined') return false
  return /mac|iphone|ipad/i.test(navigator.platform)
}

/** Named keys so `Ctrl+Shift++` can be written without breaking on `+` split. */
const KEY_NAME_MATCH: Record<string, string[]> = {
  Plus: ['+', '='],
  Minus: ['-', '_'],
  Equal: ['=', '+'],
}

export function matchesEvent(event: KeyboardEvent, text: string): boolean {
  const keys = parseKeys(text)
  if (event.ctrlKey !== keys.includes('Ctrl')) return false
  if (event.altKey !== keys.includes('Alt')) return false
  if (event.shiftKey !== keys.includes('Shift')) return false
  if (event.metaKey !== keys.includes('Meta')) return false
  const key = keys.find((part) => !MODIFIERS.includes(part))
  if (key === undefined) return false
  const aliases = KEY_NAME_MATCH[key]
  if (aliases) return aliases.includes(event.key)
  return event.key.toUpperCase() === key.toUpperCase()
}

export function isBareKey(text: string): boolean {
  return parseKeys(text).every((part) => !MODIFIERS.includes(part))
}

/** 依次轮换全部背景图片，走完最后一张回到「无背景」；档位不受影响。 */
export function nextBackground(host: CommandHost): BackgroundSelection | null {
  const current = host.background
  const index = host.images.findIndex(
    (image) => image.pluginId === current?.pluginId && image.id === current?.imageId,
  )
  const next = host.images[index + 1]
  if (!next) return null
  return {
    pluginId: next.pluginId,
    imageId: next.id,
    scrim: current?.scrim ?? 'mid',
  }
}

export function buildCommands(
  host: CommandHost,
  pluginCommands: PluginCommand[],
  overrides: KeybindingOverrides = {},
): ResolvedCommand[] {
  // The timeline only exists for a local project with a real directory; the
  // default project and remote ones have no working tree to snapshot.
  const treeProject = hasLocalWorkspace(host.project) ? host.project : null
  const builtin: ResolvedCommand[] = [
    {
      id: 'command.new-session',
      label: '新建会话',
      group: '会话',
      keys: 'Ctrl+N',
      enabled: true,
      source: 'builtin',
      run: host.newSession,
    },
    {
      id: 'session.clear',
      label: '清空当前会话记录',
      group: '会话',
      keys: null,
      enabled: true,
      source: 'builtin',
      run: () => host.dispatch({ type: 'clear-transcript', sessionId: host.session.id }),
    },
    {
      id: 'project.open',
      label: '打开项目…',
      group: '项目',
      keys: 'Ctrl+O',
      enabled: true,
      source: 'builtin',
      run: () => host.dispatch({ type: 'dialog', dialog: 'open' }),
    },
    {
      id: 'project.create',
      label: '创建项目…',
      group: '项目',
      keys: null,
      enabled: true,
      source: 'builtin',
      run: () => host.dispatch({ type: 'dialog', dialog: 'create' }),
    },
    {
      id: 'project.tree',
      label: '工程树项目…',
      group: '项目',
      keys: null,
      enabled: true,
      source: 'builtin',
      run: () => host.dispatch({ type: 'dialog', dialog: 'tree' }),
    },
    {
      id: 'remote.connect',
      label: '远程项目…',
      group: '项目',
      keys: null,
      enabled: true,
      source: 'builtin',
      run: () => host.dispatch({ type: 'dialog', dialog: 'remote' }),
    },
    {
      id: 'tree.snapshot',
      label: '为当前项目创建快照…',
      group: '项目',
      keys: null,
      enabled: host.mode === 'standard' && treeProject !== null,
      source: 'builtin',
      run: () => {
        if (!treeProject) return
        setTreeDialogTarget({
          kind: 'snapshot',
          projectId: treeProject.id,
          location: treeProject.location,
        })
        host.dispatch({ type: 'dialog', dialog: 'snapshot' })
      },
    },
    {
      id: 'tree.refresh',
      label: '刷新项目时间线',
      group: '项目',
      keys: null,
      enabled: treeProject !== null,
      source: 'builtin',
      run: () => {
        if (treeProject) void loadTree(treeProject.id, treeProject.location)
      },
    },
    {
      id: 'tree.nodes',
      label: '节点树',
      group: '项目',
      keys: null,
      enabled: treeProject !== null,
      source: 'builtin',
      run: () => {
        if (treeProject) openNodeTreeWithBranches(treeProject.id)
      },
    },
    {
      id: 'project.tree.switch',
      label: '把当前项目转为工程树',
      group: '项目',
      keys: null,
      enabled: host.project?.kind === 'local' && hasLocalWorkspace(host.project),
      source: 'builtin',
      run: () => {
        const project = host.project
        if (!project) return
        void (async () => {
          if (
            !(await confirmRequest({
              title: '转为工程树',
              body: `会在「${project.name}」里初始化 .bdynd、挂载 Git 历史并拍摄第一个快照。失败时交给默认模型自动修复，不打断你。`,
              confirmLabel: '转为工程树',
            }))
          )
            return
          void bootstrapProject(project, 'convert')
        })()
      },
    },
    {
      id: 'view.standard',
      label: '切换到标准模式',
      group: '视图',
      keys: 'Ctrl+1',
      enabled: host.mode !== 'standard',
      source: 'builtin',
      run: () => host.dispatch({ type: 'mode', mode: 'standard' }),
    },
    {
      id: 'view.focus',
      label: '切换到专注模式',
      group: '视图',
      keys: 'Ctrl+2',
      enabled: host.mode !== 'focus',
      source: 'builtin',
      run: () => host.dispatch({ type: 'mode', mode: 'focus' }),
    },
    {
      id: 'view.toggle-sidebar',
      label: '折叠 / 展开侧栏',
      group: '视图',
      keys: 'Ctrl+B',
      enabled: host.mode === 'standard',
      source: 'builtin',
      run: () => {
        toggleSidebar()
      },
    },
    {
      id: 'tasks.side-pane',
      label: '任务与汇报栏',
      group: '视图',
      keys: null,
      enabled: host.mode === 'standard',
      source: 'builtin',
      run: () => host.dispatch({ type: 'side-pane', open: !host.sidePaneOpen }),
    },
    {
      id: 'tasks.open',
      label: '后台任务…',
      group: '视图',
      keys: 'Ctrl+Shift+T',
      enabled: true,
      source: 'builtin',
      run: () => openTaskPanel(),
    },
    {
      id: 'settings.open',
      label: '打开设置',
      group: '视图',
      keys: 'Ctrl+,',
      enabled: true,
      source: 'builtin',
      run: () => host.dispatch({ type: 'dialog', dialog: 'settings' }),
    },
    {
      id: 'model.pick',
      label: '选择模型…',
      group: '视图',
      keys: 'Ctrl+M',
      enabled: true,
      source: 'builtin',
      run: () =>
        host.dispatch({
          type: 'dialog',
          dialog: host.dialog === 'model' ? null : 'model',
        }),
    },
    {
      id: 'background.cycle',
      label: '切换背景…',
      group: '背景',
      keys: null,
      enabled: host.images.length > 0,
      source: 'builtin',
      run: () => host.dispatch({ type: 'background', background: nextBackground(host) }),
    },
    {
      id: 'background.clear',
      label: '清除背景',
      group: '背景',
      keys: null,
      enabled: host.background !== null,
      source: 'builtin',
      run: () => host.dispatch({ type: 'background', background: null }),
    },
    {
      id: 'run.interrupt',
      label: '中断运行',
      group: '运行',
      keys: 'Esc',
      enabled: host.running,
      source: 'builtin',
      run: host.abort,
    },
    {
      id: 'view.zoom-in',
      label: '放大界面',
      group: '视图',
      keys: 'Ctrl+Shift+Plus',
      enabled: true,
      source: 'builtin',
      run: () => {
        bumpUiZoom(UI_ZOOM_STEP)
      },
    },
    {
      id: 'view.zoom-out',
      label: '缩小界面',
      group: '视图',
      keys: 'Ctrl+Shift+Minus',
      enabled: true,
      source: 'builtin',
      run: () => {
        bumpUiZoom(-UI_ZOOM_STEP)
      },
    },
    {
      // The webview keeps plugin modules, tool states and the stream in
      // memory; a reload is the only way to re-run `bootPlugins` after
      // installing or editing one, and it reconnects to the same host, so a
      // live run is resynced rather than lost.
      id: 'app.reload',
      label: '重新载入界面',
      group: '应用',
      keys: 'Ctrl+R',
      enabled: true,
      source: 'builtin',
      run: () => window.location.reload(),
    },
    {
      // Only the packaged shell can restart itself; in the browser preview the
      // command stays visible but disabled, like every other Tauri-only path.
      id: 'app.restart',
      label: '重启应用',
      group: '应用',
      keys: 'Ctrl+Shift+R',
      enabled: isTauriRuntime(),
      source: 'builtin',
      run: () => {
        void import('@tauri-apps/api/core')
          .then(({ invoke }) => invoke('restart_app'))
          .catch(() => undefined)
      },
    },
    {
      id: 'view.zoom-reset',
      label: '重置界面缩放',
      group: '视图',
      keys: 'Ctrl+Shift+0',
      enabled: true,
      source: 'builtin',
      run: () => {
        resetUiZoom()
      },
    },
  ]

  const ids = new Set<string>()
  const resolved: ResolvedCommand[] = []

  for (const command of builtin) {
    ids.add(command.id)
    // An override (including `null`, meaning unbound) replaces the default.
    resolved.push(
      Object.prototype.hasOwnProperty.call(overrides, command.id)
        ? { ...command, keys: overrides[command.id] }
        : command,
    )
  }

  for (const command of pluginCommands) {
    if (ids.has(command.id)) {
      // eslint-disable-next-line no-console -- 契约：dev 下 console.error 提示插件作者
      console.error(`[plugin] 命令 id 与内置重复，已忽略：${command.id}`)
      continue
    }
    ids.add(command.id)
    resolved.push({
      id: command.id,
      label: command.label,
      group: command.group,
      keys: command.keys,
      enabled: command.enabled(),
      source: 'plugin',
      run: () => void command.run(),
    })
  }

  // Builtin overrides can now collide with each other, not just with plugins:
  // one owner per accelerator, first command wins. The editor shows the loser.
  const owners = new Map<string, string>()
  for (const command of resolved) {
    if (!command.keys) continue
    const owner = owners.get(command.keys)
    if (owner) command.conflictWith = owner
    else owners.set(command.keys, command.label)
  }

  return resolved
}

export function isBound(command: ResolvedCommand): boolean {
  return command.keys !== null && command.conflictWith === undefined
}
