/**
 * Plugin-owned CSS.
 *
 * One composed `<style>` element holds every plugin's rules, in registration
 * order (later rules win at equal specificity). A plugin's rules come out as a
 * whole on disable/reload/unload, and `tokens()` gives the common case — theme
 * variables — a typed shortcut instead of string-building `:root{}`.
 *
 * A record may be gated on the owning plugin's settings (`when`); the sheet is
 * recomposed when a setting changes, so the browser never keeps a rule whose
 * toggle is off.
 *
 * The registry takes a sink for tests; production mounts into `document.head`.
 */
import { isValidWhen, whenPasses, type UiWhen } from './gates'
import { subscribeSettings } from './settings-events'

export interface CssRecord {
  pluginId: string
  key: string
  css: string
  seq: number
  when?: UiWhen
}

export type CssSink = (css: string) => void

function applyToDocument(css: string): void {
  if (typeof document === 'undefined') return
  const id = 'waw-plugin-css'
  let style = document.getElementById(id) as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.id = id
    style.setAttribute('data-waw-plugin-css', '')
    document.head.appendChild(style)
  }
  style.textContent = css
}

export function createCssRegistry(sink: CssSink = applyToDocument) {
  let records: CssRecord[] = []
  let sequence = 0

  const compose = (): string =>
    records
      .filter((record) => whenPasses(record.pluginId, record.when))
      .map((record) => `/* ${record.pluginId}:${record.key} */\n${record.css}`)
      .join('\n')

  const publish = (): void => sink(compose())

  function set(pluginId: string, key: string, css: string, when?: UiWhen): void {
    if (typeof css !== 'string') return
    if (when !== undefined && !isValidWhen(when)) {
      // eslint-disable-next-line no-console -- plugin author needs the reason
      console.error(`[plugin] 非法的 CSS when 条件：${key}`)
      return
    }
    const name = key.trim() || 'main'
    const existing = records.find((item) => item.pluginId === pluginId && item.key === name)
    const record: CssRecord = {
      pluginId,
      key: name,
      css,
      seq: existing?.seq ?? ++sequence,
      ...(when !== undefined ? { when } : {}),
    }
    records = existing
      ? records.map((item) => (item === existing ? record : item))
      : [...records, record]
    publish()
  }

  function add(pluginId: string, css: string, when?: UiWhen): () => void {
    const key = `style-${++sequence}`
    set(pluginId, key, css, when)
    return () => remove(pluginId, key)
  }

  function remove(pluginId: string, key?: string): void {
    const name = key?.trim() || 'main'
    const next = key
      ? records.filter((item) => !(item.pluginId === pluginId && item.key === name))
      : records.filter((item) => item.pluginId !== pluginId)
    if (next.length === records.length) return
    records = next
    publish()
  }

  /**
   * Theme variables. Keys must be CSS custom properties; values that could
   * terminate the declaration are rejected rather than producing a broken sheet.
   */
  function tokens(pluginId: string, vars: Record<string, string>, when?: UiWhen): void {
    const lines: string[] = []
    for (const [name, value] of Object.entries(vars)) {
      if (!/^--[a-zA-Z0-9_-]+$/.test(name)) {
        // eslint-disable-next-line no-console -- plugin author needs the reason
        console.error(`[plugin] 非法 CSS 变量名：${name}`)
        continue
      }
      if (typeof value !== 'string' || /[;{}]|\/\*|\*\//.test(value)) {
        // eslint-disable-next-line no-console -- plugin author needs the reason
        console.error(`[plugin] CSS 变量 ${name} 的值包含非法字符`)
        continue
      }
      lines.push(`  ${name}: ${value};`)
    }
    if (lines.length === 0) return
    set(pluginId, 'tokens', `:root {\n${lines.join('\n')}\n}`, when)
  }

  return {
    add,
    set,
    remove,
    tokens,
    removePlugin: (pluginId: string) => remove(pluginId),
    /** Re-evaluate gates and republish (settings changed). */
    refresh: publish,
    compose,
    list: (): readonly CssRecord[] => records,
  }
}

/** The app-wide registry the browser API writes to. */
export const cssRegistry = createCssRegistry()

/** A gated rule must appear/disappear when its setting flips. */
subscribeSettings(() => {
  if (cssRegistry.list().some((record) => record.when !== undefined)) cssRegistry.refresh()
})

/** Drop every stylesheet a plugin installed (loader disable/reload/unload). */
export function removePluginCss(pluginId: string): void {
  cssRegistry.removePlugin(pluginId)
}
