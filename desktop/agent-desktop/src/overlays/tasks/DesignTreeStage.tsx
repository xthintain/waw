/**
 * Fullscreen / dark-scrim Document Review Stage (`activeWorkshop === 'design-tree'`).
 *
 * Wraps `<DesignTreePane sessionId={session.id} />` in a spacious centered
 * stage over a dimmed scrim so long design trees and docs are comfortable to
 * review without crowding the chat.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { getDesignTreeVersion, subscribeDesignTrees } from '../../agent/design-tree-store'
import {
  closeWorkshop,
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
} from '../../agent/holographic-ui-store'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import { designTreeForSession } from '../../lib/design-tree-source'
import { DesignTreePane } from '../../main/DesignTreePane'
import { useDesktop } from '../../store'

export function DesignTreeStage() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)

  const open = getHolographicUi().activeWorkshop === 'design-tree'
  const tree = designTreeForSession(session.id)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeWorkshop()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  if (!open) return null

  return (
    <div
      className="design-tree-stage-backdrop"
      role="presentation"
      onMouseDown={() => closeWorkshop()}
    >
      <div
        className="design-tree-stage"
        role="dialog"
        aria-modal="true"
        aria-label="执行树文档审查"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="design-tree-stage-head">
          <div className="design-tree-stage-title">
            <Icon name="tree" size={14} />
            <h2>执行树 · 文档审查</h2>
            <span className="tasks-center-sub">{session.title}</span>
          </div>
          <Tip label="关闭 · Esc">
            <button
              type="button"
              className="tasks-icon-btn"
              aria-label="关闭文档审查舞台"
              onClick={() => closeWorkshop()}
            >
              <Icon name="close" size={14} />
            </button>
          </Tip>
        </header>
        <div className="design-tree-stage-body">
          {tree ? (
            <DesignTreePane sessionId={session.id} />
          ) : (
            <p className="tasks-empty">当前会话还没有执行树文档。</p>
          )}
        </div>
      </div>
    </div>
  )
}
