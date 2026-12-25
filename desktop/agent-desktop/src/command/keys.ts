/**
 * Pure keyboard-accelerator parsing & matching helpers.
 *
 * Extracted as a leaf module so `settings/keybindings.ts` does not create a
 * runtime cycle back into `command/registry.ts` via `settings/app-settings.ts`.
 */

export const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta']
const MAC_LABEL: Record<string, string> = { Ctrl: '⌘', Alt: '⌥', Shift: '⇧', Meta: '⌘' }

export function parseKeys(text: string): string[] {
  return text
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
}

export function isMac(): boolean {
  if (typeof navigator === 'undefined') return false
  return /mac|iphone|ipad/i.test(navigator.platform)
}

export function keyChips(text: string): string[] {
  const mac = isMac()
  return parseKeys(text).map((key) => {
    if (key === 'Plus') return '+'
    if (key === 'Minus') return '−'
    if (key === 'Equal') return '='
    if (key === 'Space') return 'Space'
    return mac ? (MAC_LABEL[key] ?? key.toUpperCase()) : key
  })
}

/** Named keys so `Ctrl+Shift++` can be written without breaking on `+` split. */
const KEY_NAME_MATCH: Record<string, string[]> = {
  Plus: ['+', '='],
  Minus: ['-', '_'],
  Equal: ['=', '+'],
  Space: [' ', 'Spacebar'],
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
