/**
 * The design tree a session should show: the host's live copy, or the demo
 * tree when the shell runs on fixtures. Presence drives both the pane's mount
 * and its default tab, so it lives in one place instead of three.
 */
import type { DesignTree } from '@waw/shared-types'
import { readDesignTreeFor } from '../agent/design-tree-store'
import { DEMO_DESIGN_TREE } from '../fixtures'
import { isDemoMode } from './demo-mode'

export function designTreeForSession(sessionId?: string | null): DesignTree | null {
  return readDesignTreeFor(sessionId) ?? (isDemoMode() ? DEMO_DESIGN_TREE : null)
}
