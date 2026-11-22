/**
 * User overrides for command accelerators.
 *
 * The registry owns the defaults; this module only answers "what does this
 * command listen to now?" and turns a keydown into the same text format the
 * defaults use (`Ctrl+Shift+K`). `null` means the user unbound the command:
 * it stays in the palette, just without a keyboard path.
 *
 * Pure — the caller stores the overrides (app settings) and passes them to
 * `buildCommands`.
 */
import { MODIFIERS, parseKeys } from '../command/registry'

export type KeybindingOverrides = Record<string, string | null>

/** The palette opens on this before commands are consulted. */
const RESERVED = new Set(['Ctrl+K', 'Ctrl+Shift+P'])

/**
 * Whether a keydown asks for the command palette.
 *
 * `Ctrl+K` is the app's own key and stays reserved. `Ctrl+Shift+P` is accepted
 * as well because that is the shortcut most editors use — muscle memory should
 * not land on nothing.
 */
export function isPaletteShortcut(event: {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}): boolean {
  const key = event.key.toLowerCase()
  const mod = event.ctrlKey || event.metaKey
  if (!mod) return false
  if (key === 'k') return true
  return key === 'p' && event.shiftKey
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta'])
const NAMED_KEYS: Record<string, string> = { '+': 'Plus', '-': 'Minus', '=': 'Equal' }
const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/

function isModifier(part: string): boolean {
  return (MODIFIERS as readonly string[]).includes(part)
}

/** `event.key` in the registry's vocabulary (`+` cannot be written literally). */
export function keyToken(key: string): string {
  if (NAMED_KEYS[key]) return NAMED_KEYS[key]
  return key.length === 1 ? key.toUpperCase() : key
}

/**
 * The accelerator a keydown represents, or null while the user is still
 * holding modifiers.
 *
 * Bare keys are refused except Escape and F1–F24: typing in the composer must
 * never trigger a command, and the dispatch path skips bare keys there.
 */
export function acceleratorFromEvent(event: {
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null
  const mods = [
    event.ctrlKey ? 'Ctrl' : '',
    event.altKey ? 'Alt' : '',
    event.shiftKey ? 'Shift' : '',
    event.metaKey ? 'Meta' : '',
  ].filter(Boolean)
  const token = keyToken(event.key)
  const bare = token === 'Escape' || FUNCTION_KEY.test(token)
  if (mods.length === 0 && !bare) return null
  return [...mods, token].join('+')
}

export function isReservedAccelerator(text: string): boolean {
  return RESERVED.has(text)
}

/** One non-modifier key, and either a modifier or a self-contained key. */
export function isValidAccelerator(text: string): boolean {
  const parts = parseKeys(text)
  if (parts.length === 0 || parts.length > 5) return false
  const key = parts.filter((part) => !isModifier(part))
  if (key.length !== 1 || key[0].length > 16) return false
  const mods = parts.filter(isModifier)
  // Canonical spelling: `Ctrl+Ctrl+K` and `Ctrl+K+Shift` are not accelerators
  // this app can match, so they never enter storage.
  if (new Set(mods).size !== mods.length) return false
  if (mods.length === 0) return key[0] === 'Escape' || FUNCTION_KEY.test(key[0])
  return true
}

export function sanitizeKeybindings(raw: unknown): KeybindingOverrides {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: KeybindingOverrides = {}
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || id.length > 80) continue
    if (value === null) {
      out[id] = null
      continue
    }
    if (typeof value === 'string' && isValidAccelerator(value)) out[id] = value
  }
  return out
}

/** The effective accelerator: an override (including `null`) wins over default. */
export function resolveKeys(
  id: string,
  defaultKeys: string | null,
  overrides: KeybindingOverrides,
): string | null {
  return Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id] : defaultKeys
}

/** Drop the override, returning a copy safe to store. */
export function withoutKeybinding(overrides: KeybindingOverrides, id: string): KeybindingOverrides {
  const next = { ...overrides }
  delete next[id]
  return next
}
