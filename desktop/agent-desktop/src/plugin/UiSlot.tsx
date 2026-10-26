/**
 * `<UiSlot id="chat.composer">{default}</UiSlot>` wraps one shell region.
 *
 * With no contributions it returns `children` unchanged — no wrapper element,
 * so existing DOM/CSS is untouched. With contributions it composes:
 * hide → nothing; replace → plugin render; wrap → nested renders; before/after
 * → siblings. Every plugin render runs inside its own component, so hooks in a
 * plugin's render function are legal and stable across re-renders.
 */
import {
  Component,
  createContext,
  createElement,
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { getUiVersion, resolveUiSlot, subscribeUi, type UiContribution } from './ui-registry'

/**
 * Ancestor slot ids, used only to diagnose a slot nested inside itself — that
 * would apply the same override twice and is always a shell bug.
 */
const SlotPathContext = createContext<readonly string[]>([])

/**
 * A plugin's render is third-party code. If it throws, only that contribution
 * disappears (with a console error); the shell stays mounted. The boundary
 * remounts when the contribution is re-registered (new seq → new key).
 */
export class ContributionBoundary extends Component<{ children?: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(error: unknown): void {
    // eslint-disable-next-line no-console -- plugin author needs the reason
    console.error('[plugin] UI contribution render failed:', error)
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}

function ContributionView({
  contribution,
  children,
}: {
  contribution: UiContribution
  children: ReactNode
}) {
  const render = contribution.render
  if (!render) return null
  return createElement(Fragment, null, render({ id: contribution.id, children }))
}

/** One isolated contribution; `key` belongs to the boundary, not the view. */
function bounded(key: string, contribution: UiContribution, children: ReactNode): ReactNode {
  return createElement(
    ContributionBoundary,
    { key },
    createElement(ContributionView, { contribution, children }),
  )
}

export function UiSlot({ id, children }: { id: string; children?: ReactNode }) {
  useSyncExternalStore(subscribeUi, getUiVersion, getUiVersion)
  const parentPath = useContext(SlotPathContext)
  const nested = parentPath.includes(id)
  useEffect(() => {
    if (nested) {
      // eslint-disable-next-line no-console -- this is a shell wiring bug
      console.error(`[plugin] UI slot "${id}" 嵌套在自身内部；覆盖会被应用多次`)
    }
  }, [nested, id])
  const path = useMemo(() => (nested ? parentPath : [...parentPath, id]), [nested, parentPath, id])

  const resolved = resolveUiSlot(id)
  if (resolved.hidden) return null

  const fallback = children ?? null
  let node: ReactNode = resolved.replace
    ? bounded(String(resolved.replace.seq), resolved.replace, fallback)
    : fallback

  // First registered wrap is the OUTERMOST: later plugins decorate the whole
  // result, not just the original component.
  for (let i = resolved.wraps.length - 1; i >= 0; i -= 1) {
    const contribution = resolved.wraps[i]!
    node = bounded(`wrap-${contribution.seq}`, contribution, node)
  }

  if (resolved.before.length === 0 && resolved.after.length === 0) {
    return createElement(SlotPathContext.Provider, { value: path }, node)
  }

  return createElement(
    SlotPathContext.Provider,
    { value: path },
    createElement(
      Fragment,
      null,
      ...resolved.before.map((contribution) =>
        bounded(`before-${contribution.seq}`, contribution, null),
      ),
      node,
      ...resolved.after.map((contribution) =>
        bounded(`after-${contribution.seq}`, contribution, null),
      ),
    ),
  )
}
