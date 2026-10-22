/**
 * layout-showcase — one plugin, all three UI slots, and a lifecycle you can
 * watch change on screen.
 *
 * WHAT IT DEMONSTRATES
 *
 *   · layout      a `panel` docked right, a `topbar` widget in the header tray,
 *                 and an `overlay` you open from `/plugins` (enter on its row).
 *   · lifecycle   it reports `boot` → `active` → `done` itself, on a timer, so
 *                 the pill in the registry / pane header / topbar changes while
 *                 you look at it. The host never guesses: the plugin is the only
 *                 source of truth about its own state.
 *   · pids        it reports NO child PIDs, on purpose, and the panel says why —
 *                 a UI plugin runs inside the host process, so it owns no child.
 *                 A plugin that spawns something (see `echo-tools.mjs`) is the
 *                 case that fills that column.
 *   · theming     the panel is drawn with the host's colour tokens, so a plugin
 *                 UI reads as part of the same interface rather than a guest.
 *
 * NO IMPORTS. Everything it needs — ink's primitives, React's createElement and
 * hooks — arrives through `api.ui`, because a plugin lives in the user's config
 * directory where `import 'ink'` has nothing to resolve against.
 *
 * INSTALL: copy this file into `~/.waw/tui/plugins/` and restart the CLI.
 */

const COLORS = {
  accent: '#45E0C0',
  ink: '#D8E0EE',
  dim: '#5B6B80',
  warn: '#F5B942',
}

/** Which lifecycle word to show, and its colour. */
function lifeColor(lifecycle) {
  if (lifecycle === 'active') return COLORS.accent
  if (lifecycle === 'error') return COLORS.warn
  if (lifecycle === 'done') return '#4ADE80'
  return COLORS.dim
}

export default function layoutShowcase(api) {
  const { Box, Text, h, useEffect, useState } = api.ui

  // The plugin's own clock. Started when the module loads, so the panel and the
  // topbar agree on how long this plugin has been around.
  const startedAt = Date.now()

  /**
   * The right-hand panel: identity, live lifecycle, elapsed time, and the pid
   * column explained. It re-renders whenever the host does (the host redraws on
   * every status change), so the elapsed time stays honest without polling.
   */
  function Panel({ ctx }) {
    const [, tick] = useState(0)
    // One second of resolution: the panel shows seconds, so redrawing faster
    // would only burn frames on a quiet screen.
    useEffect(() => {
      const t = setInterval(() => tick((n) => n + 1), 1000)
      return () => clearInterval(t)
    }, [])

    const seconds = Math.floor((Date.now() - startedAt) / 1000)
    const surfaces = ['panel (docked right)', 'topbar widget', 'overlay']
    return h(
      Box,
      { flexDirection: 'column', paddingX: 1 },
      h(
        Box,
        {},
        h(Text, { color: COLORS.accent }, '◆ '),
        h(Text, { color: COLORS.ink, bold: true }, 'layout-showcase'),
        h(Text, { color: lifeColor(ctx.lifecycle) }, `  [${ctx.lifecycle}]`),
      ),
      h(Text, { color: COLORS.dim }, `up ${seconds}s`),
      h(Box, { marginTop: 1 }),
      h(Text, { color: COLORS.dim }, 'slots claimed'),
      ...surfaces.map((s) => h(Text, { key: s, color: COLORS.ink }, `  · ${s}`)),
      h(Box, { marginTop: 1 }),
      h(Text, { color: COLORS.dim }, 'child processes'),
      h(
        Text,
        { color: COLORS.ink },
        ctx.pids.length > 0
          ? `  · ${ctx.pids.join(', ')}`
          : '  · none — this plugin runs in the host',
      ),
      h(Box, { marginTop: 1 }),
      h(Text, { color: COLORS.dim }, 'open the overlay from /plugins (enter)'),
      h(Text, { color: COLORS.dim }, `close this pane with ${'×'} in its header`),
    )
  }

  /** The fullscreen surface. The host opens it when you pick this row. */
  function Overlay() {
    const seconds = Math.floor((Date.now() - startedAt) / 1000)
    return h(
      Box,
      { flexDirection: 'column' },
      h(Text, { color: COLORS.accent, bold: true }, 'layout-showcase — overlay'),
      h(Box, { marginTop: 1 }),
      h(
        Text,
        { color: COLORS.dim },
        'This is the same plugin as the docked panel, drawn in a third slot.',
      ),
      h(Text, { color: COLORS.ink }, `It has been mounted for ${seconds}s.`),
      h(Box, { marginTop: 1 }),
      h(
        Text,
        { color: COLORS.dim },
        'esc closes this surface and returns to the stream — the panel stays docked.',
      ),
      h(Box, { marginTop: 1 }),
      h(
        Text,
        { color: COLORS.dim },
        'The plugin reports its own lifecycle; the host only renders the report.',
      ),
    )
  }

  /** The header widget: deliberately one line, because that is the whole slot. */
  function Topbar() {
    const [, tick] = useState(0)
    useEffect(() => {
      const t = setInterval(() => tick((n) => n + 1), 1000)
      return () => clearInterval(t)
    }, [])
    const seconds = Math.floor((Date.now() - startedAt) / 1000)
    return h(
      Text,
      {},
      h(Text, { color: COLORS.accent }, '◆ '),
      h(Text, { color: COLORS.ink }, `showcase ${seconds}s`),
    )
  }

  // ── the three mounts ───────────────────────────────────────────────────────
  // Each mount claims a slot and reports `boot`: the plugin is not usable yet.
  api.mount({
    uiId: 'showcase.panel',
    plugin: 'layout-showcase',
    title: 'showcase · panel',
    slot: 'panel',
    edge: 'right',
    lifecycle: 'boot',
    pids: [],
    render: (ctx) => h(Panel, { ctx }),
  })

  api.mount({
    uiId: 'showcase.topbar',
    plugin: 'layout-showcase',
    title: 'showcase',
    slot: 'topbar',
    lifecycle: 'boot',
    pids: [],
    render: (ctx) => h(Topbar, { ctx }),
  })

  api.mount({
    uiId: 'showcase.overlay',
    plugin: 'layout-showcase',
    title: 'showcase · overlay',
    slot: 'overlay',
    lifecycle: 'boot',
    pids: [],
    render: (ctx) => h(Overlay, { ctx }),
  })

  // ── the lifecycle, reported by the plugin itself ───────────────────────────
  // `boot` is what a mount means; `active` says the surface is now live. The
  // later `done` is this demo finishing its work — the pane stays, and closing
  // it is the user's call, not a lifecycle event.
  const toActive = setTimeout(() => {
    for (const uiId of ['showcase.panel', 'showcase.topbar', 'showcase.overlay'])
      api.status(uiId, 'active')
  }, 500)

  const toDone = setTimeout(() => {
    for (const uiId of ['showcase.panel', 'showcase.topbar', 'showcase.overlay'])
      api.status(uiId, 'done')
  }, 30_000)

  // The host calls this once, at exit. A plugin that leaves timers behind keeps
  // the process alive after the user has quit — which shows up as a CLI that
  // will not close.
  return () => {
    clearTimeout(toActive)
    clearTimeout(toDone)
  }
}
