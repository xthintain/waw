import { useCallback, useMemo, useState } from 'react'
import { createLogger } from '../../shared/logger'
import { detectActiveTrigger, parseInvocation, replaceRange } from './parse'
import { atPathSuggestions, toDollarResourceSuggestItems, toSuggestItems } from './registry'
import type { SlashResourceItem, SlashSuggestItem } from './types'

const log = createLogger('slash.input')

export interface UseSlashInputOptions {
  value: string
  onChange: (value: string) => void
  cursor: number
  onCursorChange: (cursor: number) => void
  /** Hub 资源：供 `$` 按名称补全 */
  resources?: SlashResourceItem[]
}

export function useSlashInput({
  value,
  onChange,
  cursor,
  onCursorChange,
  resources = [],
}: UseSlashInputOptions) {
  const [selectedIndex, setSelectedIndex] = useState(0)

  const trigger = useMemo(() => detectActiveTrigger(value, cursor), [value, cursor])

  const suggestions: SlashSuggestItem[] = useMemo(() => {
    if (!trigger) return []
    if (trigger.prefix === '@') return atPathSuggestions(trigger.query)
    if (trigger.prefix === '$') return toDollarResourceSuggestItems(trigger.query, resources)
    return toSuggestItems('/', trigger.query)
  }, [trigger, resources])

  const menuOpen = suggestions.length > 0 && trigger !== null

  const applySuggestion = useCallback(
    (item: SlashSuggestItem) => {
      if (!trigger) return
      const end = cursor
      const { text, cursor: nextCursor } = replaceRange(value, trigger.start, end, item.insertText)
      log.debug('apply suggestion', { id: item.id, insert: item.insertText })
      onChange(text)
      onCursorChange(nextCursor)
      setSelectedIndex(0)
    },
    [trigger, cursor, value, onChange, onCursorChange],
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!menuOpen) return false
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedIndex((i) => (i + 1) % suggestions.length)
        return true
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSelectedIndex((i) => (i - 1 + suggestions.length) % suggestions.length)
        return true
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && e.metaKey)) {
        e.preventDefault()
        const item = suggestions[selectedIndex]
        if (item) applySuggestion(item)
        return true
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSelectedIndex(0)
        return true
      }
      return false
    },
    [menuOpen, suggestions, selectedIndex, applySuggestion],
  )

  const parsedCommand = useMemo(() => parseInvocation(value), [value])

  return {
    trigger,
    suggestions,
    menuOpen,
    selectedIndex,
    setSelectedIndex,
    applySuggestion,
    handleKeyDown,
    parsedCommand,
  }
}
