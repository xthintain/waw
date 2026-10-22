import { useEffect, useState } from 'react'
import { isReasoningEffort } from '../llm/reasoning'
import type { ReasoningEffort } from '../llm/types'
import {
  clampUiZoom,
  isFontFamilyId,
  isFontSizeId,
  UI_ZOOM_DEFAULT,
  type FontFamilyId,
  type FontSizeId,
} from './typography'

export type ShellPolicy = 'ask' | 'allowCustomCwd' | 'deny'

export type AppSettings = {
  appearance: 'light' | 'dark' | 'system'
  language: string
  restoreSession: boolean
  minimizeToTray: boolean
  reasoning: ReasoningEffort
  sendKey: 'enter' | 'ctrl-enter'
  workspaceRoot: string
  shellPolicy: ShellPolicy
  browserAutomation: boolean
  /** 界面正文字号档 */
  fontSize: FontSizeId
  /** 界面正文字体 */
  fontFamily: FontFamilyId
  /** 界面缩放（1 = 100%） */
  uiZoom: number
}

const STORAGE_KEY = 'waw:desktop:app-settings'
/** 一次性：把会裁切底部输入框的旧 uiZoom（如 1.15）收回 100%。 */
const ZOOM_FIT_MIGRATION_KEY = 'waw:desktop:zoom-fit-v1'
const listeners = new Set<() => void>()

export const DEFAULT_APP_SETTINGS: AppSettings = {
  appearance: 'light',
  language: 'zh-CN',
  restoreSession: true,
  minimizeToTray: false,
  reasoning: 'medium',
  sendKey: 'enter',
  workspaceRoot: '',
  shellPolicy: 'ask',
  browserAutomation: true,
  fontSize: 'md',
  fontFamily: 'default',
  uiZoom: UI_ZOOM_DEFAULT,
}

function emit() {
  for (const listener of listeners) listener()
}

function normalize(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const base = { ...DEFAULT_APP_SETTINGS, ...(raw ?? {}) }
  if (!isReasoningEffort(base.reasoning)) {
    base.reasoning = 'medium'
  }
  if (!['ask', 'allowCustomCwd', 'deny'].includes(base.shellPolicy)) {
    base.shellPolicy = 'ask'
  }
  if (!isFontSizeId(String(base.fontSize))) base.fontSize = 'md'
  if (!isFontFamilyId(String(base.fontFamily))) base.fontFamily = 'default'
  base.uiZoom = clampUiZoom(Number(base.uiZoom))
  return base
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
    return normalize(JSON.parse(raw) as Partial<AppSettings>)
  } catch {
    return { ...DEFAULT_APP_SETTINGS }
  }
}

function migrateZoomFit(current: AppSettings): AppSettings {
  try {
    if (localStorage.getItem(ZOOM_FIT_MIGRATION_KEY)) return current
    localStorage.setItem(ZOOM_FIT_MIGRATION_KEY, '1')
    if (current.uiZoom === UI_ZOOM_DEFAULT) return current
    const next = normalize({ ...current, uiZoom: UI_ZOOM_DEFAULT })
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
  settings = normalize({ ...settings, ...patch })
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // ignore
  }
  emit()
  return settings
}

export function useAppSettings(): [AppSettings, (patch: Partial<AppSettings>) => void] {
  const [snapshot, setSnapshot] = useState(settings)
  useEffect(() => subscribeAppSettings(() => setSnapshot(getAppSettings())), [])
  return [snapshot, patchAppSettings]
}
