/**
 * One placement of the shared native browser view.
 *
 * The toolbar and the blank rectangle are DOM; the page itself is a native
 * child webview painted above them at the rectangle's exact bounds. That is
 * why the bounds are re-synced from a rAF loop (position-only changes such as
 * collapsing the sidebar never fire a ResizeObserver) and why the view is
 * hidden whenever something must cover the pane: dialogs, the command palette,
 * the full node tree, the parallel drawer and the task panel all render in the
 * DOM, and a native child always paints above it.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { getPendingHitl, subscribeHitl } from '../agent/hitl-store'
import {
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
} from '../agent/holographic-ui-store'
import { getSelectedParallel, parallelSnapshot, subscribeParallel } from '../agent/parallel-store'
import { getTaskPanelVersion, subscribeTaskPanel, taskPanelOpen } from '../agent/task-panel-store'
import { getTreeVersion, nodeTreeUi, subscribeTree } from '../agent/tree-store'
import { getDialogRequest, subscribeDialogRequests } from '../lib/dialog-request'
import { browserOccluded } from './browser-occlusion'
import { UiSlot } from '../plugin/UiSlot'
import { isTauriRuntime } from '../shell/isTauri'
import { Icon } from '../components/ui/Icon'
import { useDesktop } from '../store'
import {
  browserAction,
  browserHomepage,
  browserOwner,
  browserRectOf,
  browserSnapshot,
  claimBrowser,
  getBrowserVersion,
  navigateBrowser,
  openBrowser,
  releaseBrowser,
  showBrowser,
  hideBrowser,
  subscribeBrowser,
  syncBrowserBounds,
  takePendingBrowserUrl,
  type BrowserPlacement,
} from './browser-store'

export function BrowserPane({ location }: { location: BrowserPlacement }) {
  useSyncExternalStore(subscribeBrowser, getBrowserVersion, getBrowserVersion)
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)
  useSyncExternalStore(subscribeParallel, parallelSnapshot, parallelSnapshot)
  useSyncExternalStore(subscribeTaskPanel, getTaskPanelVersion, getTaskPanelVersion)
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const hui = getHolographicUi()
  const pendingHitl = useSyncExternalStore(subscribeHitl, getPendingHitl, getPendingHitl)
  const dialogRequest = useSyncExternalStore(
    subscribeDialogRequests,
    getDialogRequest,
    getDialogRequest,
  )
  const { state } = useDesktop()
  const snapshot = browserSnapshot()
  const tauri = isTauriRuntime()

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const occludedRef = useRef(false)
  const forceSyncRef = useRef(false)
  const [draft, setDraft] = useState(snapshot.url)
  const [editing, setEditing] = useState(false)

  const treeUi = nodeTreeUi()
  // Mirror App's full-screen condition exactly: the node tree only paints over
  // the shell while its project still exists. `layout` survives closeNodeTree()
  // and a deleted project leaves a stale id, so checking layout alone would
  // hide the browser forever.
  const fullTree =
    Boolean(treeUi.projectId) &&
    state.projects.some((project) => project.id === treeUi.projectId) &&
    treeUi.layout === 'full'
  const occluded = browserOccluded({
    dialog: state.dialog !== null,
    palette: state.palette,
    fullTree,
    parallel: getSelectedParallel() !== null,
    taskPanel: taskPanelOpen(),
    // Native child paints above DOM: hide it for approvals, ask_human,
    // ui::present galleries and app confirm/prompt dialogs too (SEC-107).
    pendingHitl: pendingHitl !== null,
    dialogRequest: dialogRequest !== null,
    scrimChat: state.mode === 'focus' && hui.scrimOpen,
    contextualOverlay: hui.activePopover !== null,
    fullscreenWorkshop: hui.activeWorkshop !== null,
  })
  occludedRef.current = occluded

  // The bar follows the page unless the user is typing in it.
  useEffect(() => {
    if (!editing) setDraft(snapshot.url)
  }, [snapshot.url, editing])

  /** The placeholder's box, or a 1px box while it is still laying out. */
  function boundsNow() {
    const element = viewportRef.current
    if (!element) return { x: 0, y: 0, width: 1, height: 1 }
    return browserRectOf(element.getBoundingClientRect())
  }

  // Claim the view and load the first page when either placement shows. A URL
  // requested before the pane existed (`/browser <url>`, a target=_blank
  // event) wins over the homepage, so the two effects cannot race.
  useEffect(() => {
    claimBrowser(location)
    let frame = 0
    if (tauri && !browserSnapshot().created) {
      const pending = takePendingBrowserUrl()
      frame = requestAnimationFrame(() => {
        void openBrowser(pending ?? browserHomepage(), boundsNow()).then(() => {
          // WebView2 creation can outlive this placement: the cleanup's hide
          // was a no-op before the view existed, and no effect is left to hide
          // the freshly shown view. Only hide when nobody else claimed it.
          if (browserOwner() === null) void hideBrowser()
        })
      })
    }
    return () => {
      cancelAnimationFrame(frame)
      releaseBrowser(location)
    }
    // Mount/unmount is the placement's lifetime; `location` is fixed per pane.
  }, [location])

  // A link that asked for a new window is loaded here instead; queue it until
  // the viewport exists, then consume it once.
  useEffect(() => {
    if (!snapshot.pendingUrl) return
    const url = takePendingBrowserUrl()
    if (url) void openBrowser(url, boundsNow())
  }, [snapshot.pendingUrl])

  // Show/hide for occlusion. The page keeps its state while hidden.
  useEffect(() => {
    if (!tauri) return
    if (occluded) {
      void hideBrowser()
      return
    }
    if (!snapshot.created) return
    const bounds = boundsNow()
    if (bounds.width < 1 || bounds.height < 1) return
    void syncBrowserBounds(bounds).then(() => showBrowser())
  }, [occluded, snapshot.created, tauri])

  // A DPI change may leave CSS rects identical; force one resync.
  useEffect(() => {
    if (!tauri) return
    let unlisten: (() => void) | null = null
    let cancelled = false
    void getCurrentWindow()
      .onScaleChanged(() => {
        forceSyncRef.current = true
      })
      .then((fn) => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(() => {})
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [tauri])

  // Position-only changes (sidebar collapse, pane resize, mode switch) need a
  // polled rect: ResizeObserver sees size, not movement.
  useEffect(() => {
    let frame = 0
    let last = ''
    let lastAt = 0
    const tick = (now: number) => {
      const element = viewportRef.current
      if (element && !occludedRef.current) {
        if (forceSyncRef.current) {
          forceSyncRef.current = false
          last = ''
        }
        const rect = element.getBoundingClientRect()
        const key = `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`
        if (key !== last && now - lastAt >= 24 && rect.width >= 1 && rect.height >= 1) {
          last = key
          lastAt = now
          void syncBrowserBounds(browserRectOf(rect))
        }
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])

  function submit(event: FormEvent) {
    event.preventDefault()
    const value = draft.trim()
    if (!value) return
    setEditing(false)
    if (!tauri) {
      void navigateBrowser(value)
      return
    }
    if (!snapshot.created) void openBrowser(value, boundsNow())
    else void navigateBrowser(value)
  }

  const body = (
    <div className="browser-pane" data-placement={location}>
      <form className="browser-chrome" onSubmit={submit}>
        <div className="browser-nav" role="group" aria-label="页面导航">
          <button
            type="button"
            className="browser-btn"
            title="后退"
            aria-label="后退"
            onClick={() => void browserAction('back')}
          >
            ‹
          </button>
          <button
            type="button"
            className="browser-btn"
            title="前进"
            aria-label="前进"
            onClick={() => void browserAction('forward')}
          >
            ›
          </button>
          <button
            type="button"
            className="browser-btn"
            title={snapshot.loading ? '停止' : '刷新'}
            aria-label={snapshot.loading ? '停止' : '刷新'}
            onClick={() => void browserAction(snapshot.loading ? 'stop' : 'reload')}
          >
            {snapshot.loading ? '×' : '⟳'}
          </button>
        </div>
        <input
          className="browser-address"
          value={draft}
          placeholder="输入网址或搜索"
          aria-label="地址"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
        />
        <button type="submit" className="browser-go" disabled={!draft.trim()}>
          打开
        </button>
      </form>

      <div
        className="browser-viewport"
        ref={viewportRef}
        data-created={snapshot.created ? '' : undefined}
        data-occluded={occluded ? '1' : undefined}
      >
        {!tauri ? (
          <div className="browser-empty">
            <Icon name="globe" size={22} />
            <strong>内置浏览器仅在桌面应用中可用</strong>
            <span>浏览器开发页（:5190）没有原生 WebView；桌面版会在这里载入真实内核。</span>
          </div>
        ) : !snapshot.created ? (
          <div className="browser-empty">
            <Icon name="globe" size={22} />
            <strong>{snapshot.loading ? '正在打开…' : '输入网址打开页面'}</strong>
            <span>Windows 使用 WebView2（Chromium），Linux / macOS 使用系统 WebKit。</span>
          </div>
        ) : null}
        {occluded && (snapshot.created || (state.mode === 'focus' && hui.scrimOpen)) ? (
          <div className="browser-occluded-backdrop" aria-hidden="true">
            <div className="browser-occluded-card">
              <Icon name="globe" size={18} />
              <strong>{snapshot.url || '内置浏览器画面已定格'}</strong>
              <span>关闭上层浮层后自动恢复实时画面</span>
            </div>
          </div>
        ) : null}
        {snapshot.error ? <p className="browser-error">{snapshot.error}</p> : null}
      </div>
    </div>
  )

  // Both ids are literal so the slot catalogue's source scan sees them. The
  // browser is a built-in plugin; either placement may be replaced/wrapped.
  return location === 'side' ? (
    <UiSlot id="chat.side-pane.browser">{body}</UiSlot>
  ) : (
    <UiSlot id="stage.browser">{body}</UiSlot>
  )
}
