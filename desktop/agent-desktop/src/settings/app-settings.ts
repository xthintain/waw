import { useEffect, useState } from 'react'
import type { ReasoningEffort } from '../llm/types'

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
}

const STORAGE_KEY = 'waw:desktop:app-settings'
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
}

function emit() {
  for (const listener of listeners) listener()
}

function normalize(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const base = { ...DEFAULT_APP_SETTINGS, ...(raw ?? {}) }
  if (
    !['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(base.reasoning)
  ) {
    base.reasoning = 'medium'
  }
  if (!['ask', 'allowCustomCwd', 'deny'].includes(base.shellPolicy)) {
    base.shellPolicy = 'ask'
  }
  return base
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

let settings = typeof localStorage === 'undefined' ? { ...DEFAULT_APP_SETTINGS } : readRaw()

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
