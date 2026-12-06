import { useEffect, useState } from 'react'
import { isReasoningEffort } from '../llm/reasoning'
import { pushNotice } from '../lib/app-notice'
import type { ReasoningEffort } from '../llm/types'
import { sanitizeKeybindings, type KeybindingOverrides } from './keybindings'
import {
  clampUiZoom,
  isFontFamilyId,
  isFontSizeId,
  UI_ZOOM_DEFAULT,
  type FontFamilyId,
  type FontSizeId,
} from './typography'

export type AppearanceMode = 'light' | 'dark' | 'system'

/**
 * How a tool call is drawn in the transcript.
 *
 * - `beats` 两拍卡：折叠时在「思考」与「调用」之间切换，展开后执行与输出直接铺开。
 * - `web` 网页版：单行头（描述 + 工具名 + 状态 + 耗时），展开看执行与输出。
 * - `line` 单行流：只有状态点与一行描述，展开看执行与输出，像日志。
 * - `ambient` 融入：默认折叠、去方块外框与实底，沿细竖轨融入画布与壁纸主题。
 */
export type ToolCardStyle = 'beats' | 'web' | 'line' | 'ambient'

/**
 * Preferences the shell actually honours.
 *
 * Only keys with a working control belong here: an entry that no component
 * reads is worse than no entry, because the panel shows a switch that does
 * nothing. Old JSON may still carry retired keys — `normalizeAppSettings`
 * rebuilds the object from this list, so they disappear on the next write.
 */
export type AppSettings = {
  appearance: AppearanceMode
  reasoning: ReasoningEffort
  /** 界面正文字号档 */
  fontSize: FontSizeId
  /** 界面正文字体 */
  fontFamily: FontFamilyId
  /** 界面缩放（1 = 100%） */
  uiZoom: number
  /** 工具执行卡的展示形态 */
  toolCardStyle: ToolCardStyle
  /** 命令快捷键覆盖：`null` 表示用户取消了该命令的按键。 */
  keybindings: KeybindingOverrides
}

const STORAGE_KEY = 'waw:desktop:app-settings'
/** 一次性：把会裁切底部输入框的旧 uiZoom（如 1.15）收回 100%。 */
const ZOOM_FIT_MIGRATION_KEY = 'waw:desktop:zoom-fit-v1'
const listeners = new Set<() => void>()

export const DEFAULT_APP_SETTINGS: AppSettings = {
  appearance: 'light',
  reasoning: 'medium',
  fontSize: 'md',
  fontFamily: 'default',
  uiZoom: UI_ZOOM_DEFAULT,
  toolCardStyle: 'ambient',
  keybindings: {},
}

function emit() {
  for (const listener of listeners) listener()
}

function isAppearance(value: unknown): value is AppearanceMode {
  return value === 'light' || value === 'dark' || value === 'system'
}

export function isToolCardStyle(value: unknown): value is ToolCardStyle {
  return value === 'beats' || value === 'web' || value === 'line' || value === 'ambient'
}

/** Rebuild from known keys only, so retired settings cannot survive a write. */
export function normalizeAppSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const source = raw ?? {}
  return {
    appearance: isAppearance(source.appearance)
      ? source.appearance
      : DEFAULT_APP_SETTINGS.appearance,
    reasoning: isReasoningEffort(source.reasoning)
      ? source.reasoning
      : DEFAULT_APP_SETTINGS.reasoning,
    fontSize: isFontSizeId(String(source.fontSize))
      ? (source.fontSize as FontSizeId)
      : DEFAULT_APP_SETTINGS.fontSize,
    fontFamily: isFontFamilyId(String(source.fontFamily))
      ? (source.fontFamily as FontFamilyId)
      : DEFAULT_APP_SETTINGS.fontFamily,
    uiZoom: clampUiZoom(Number(source.uiZoom)),
    toolCardStyle: isToolCardStyle(source.toolCardStyle)
      ? source.toolCardStyle
      : DEFAULT_APP_SETTINGS.toolCardStyle,
    keybindings: sanitizeKeybindings(source.keybindings),
  }
}

export function bumpUiZoom(delta: number): AppSettings {
  return patchAppSettings({ uiZoom: clampUiZoom(getAppSettings().uiZoom + delta) })
}

export function resetUiZoom(): AppSettings {
  return patchAppSettings({ uiZoom: UI_ZOOM_DEFAULT })
}

function readRaw(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_APP_SETTINGS }
    return normalizeAppSettings(JSON.parse(raw) as Partial<AppSettings>)
  } catch {
    return { ...DEFAULT_APP_SETTINGS }
  }
}

function migrateZoomFit(current: AppSettings): AppSettings {
  try {
    if (localStorage.getItem(ZOOM_FIT_MIGRATION_KEY)) return current
    localStorage.setItem(ZOOM_FIT_MIGRATION_KEY, '1')
    if (current.uiZoom === UI_ZOOM_DEFAULT) return current
    const next = normalizeAppSettings({ ...current, uiZoom: UI_ZOOM_DEFAULT })
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    return next
  } catch {
    return current
  }
}

let settings =
  typeof localStorage === 'undefined' ? { ...DEFAULT_APP_SETTINGS } : migrateZoomFit(readRaw())

export function getAppSettings(): AppSettings {
  return settings
}

export function subscribeAppSettings(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function patchAppSettings(patch: Partial<AppSettings>): AppSettings {
  settings = normalizeAppSettings({ ...settings, ...patch })
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    pushNotice('storage', '本地存储写入失败：设置可能不会保留，请检查磁盘空间或隐私模式。')
  }
  emit()
  return settings
}

export function useAppSettings(): [AppSettings, (patch: Partial<AppSettings>) => void] {
  const [snapshot, setSnapshot] = useState(settings)
  useEffect(() => subscribeAppSettings(() => setSnapshot(getAppSettings())), [])
  return [snapshot, patchAppSettings]
}
