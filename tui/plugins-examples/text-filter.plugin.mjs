/**
 * text-filter — a plugin that sits BETWEEN the LLM and the screen.
 *
 * WHAT IT DEMONSTRATES, and why it is the interesting one
 *
 *   The other example plugin (`echo-tools`) brings TOOLS: it adds things the
 *   model can call. This one changes what the model's ANSWER looks like on its
 *   way to the display — it inserts a stage into the `itemToBlock` pipeline,
 *   which is the seam between the LLM's stream and the transcript.
 *
 *   That is the difference between a plugin that is a TERMINAL (told things,
 *   draws a panel) and one that is part of the program's FLOW. Before this
 *   handle existed, the second was impossible: `itemBlock` was called directly
 *   inside the agent loop, so "what a stream item becomes" was fixed.
 *
 *   The chain looks like this, and this plugin is the middle box:
 *
 *       llm.stream()  →  [ this stage ]  →  itemBlock()  →  block → screen
 *
 *   A stage receives the item and a `next` that runs the REST of the chain. It
 *   may rewrite the input going in, rewrite the result coming out, or decline to
 *   call `next` — which drops the frame entirely.
 *
 * WHAT IT DOES
 *
 *   Counts what passes through, and optionally masks a pattern the user set. Both
 *   are deliberately trivial: the point is the POSITION, not the transformation.
 *   A plugin that did something clever here would obscure whether the seam works.
 *
 * WHY THE PANEL MATTERS
 *
 *   `insertStage` returns `{ ok, reason }` rather than throwing, and this plugin
 *   RENDERS THE REFUSAL. A stage that silently failed to install looks exactly
 *   like one that installed and had no effect — the panel is what tells them
 *   apart, and the reason string is the only place that information exists.
 *
 * INSTALL: copy this file into `~/.waw/tui/plugins/` and restart the CLI.
 * It has no helper files and no imports — a plugin lives where nothing resolves
 * `node_modules`, so everything it uses comes from `api`.
 */

const COLORS = { accent: '#45E0C0', ink: '#D8E0EE', dim: '#5B6B80', warn: '#F5B942' }

/** The pipeline this plugin installs into, and the stage's id within it. */
const PIPELINE = 'itemToBlock'
const STAGE_ID = 'text-filter.mask'

export default function textFilter(api) {
  const { Box, Text, h, useState, useEffect } = api.ui

  // What has passed through, so the panel can prove the stage is live. A count
  // of zero after a reply means the stage is NOT in the pipeline, which is the
  // one thing a screenshot of a static panel could not tell you.
  let seen = 0
  let masked = 0
  const listeners = new Set()

  const notify = () => {
    for (const fn of listeners) fn()
  }

  /**
   * The stage.
   *
   * `next(input)` runs everything after this point — including `itemBlock`. The
   * result is a block or null, so the check is on what came back, not on what
   * went in: by the time this runs, the shape is already decided.
   */
  const stage = (item, next) => {
    seen += 1
    const block = next(item)
    // Only text is masked. A thinking block is the model reasoning with itself
    // and rewriting it would make the transcript lie about what it thought.
    if (block && block.kind === 'text' && typeof block.text === 'string') {
      const out = block.text.replaceAll('SECRET', '██████')
      if (out !== block.text) {
        masked += 1
        notify()
        return { ...block, text: out }
      }
    }
    notify()
    return block
  }

  const installed = api.modules.insertStage(PIPELINE, { id: STAGE_ID, stage })

  function Panel() {
    const [, force] = useState(0)
    useEffect(() => {
      const fn = () => force((n) => n + 1)
      listeners.add(fn)
      return () => listeners.delete(fn)
    }, [])

    const mods = api.modules.modules()
    const stages = api.modules.stages(PIPELINE)

    return h(
      Box,
      { flexDirection: 'column' },
      h(
        Text,
        { color: COLORS.accent, bold: true },
        `text-filter · ${installed.ok ? 'in the pipeline' : 'NOT installed'}`,
      ),
      // The refusal, in full. Without this the plugin would look identical to
      // one that installed and simply had nothing to do.
      installed.ok ? null : h(Text, { color: COLORS.warn }, `  refused: ${installed.reason}`),
      h(Text, { color: COLORS.dim }, `  pipeline ${PIPELINE}: [${stages.join(' → ')}]`),
      h(Text, { color: COLORS.ink }, `  frames seen ${seen} · masked ${masked}`),
      h(
        Text,
        { color: COLORS.dim },
        `  modules: ${mods.length ? mods.map((m) => m.id).join(', ') : '(none reported)'}`,
      ),
    )
  }

  // `plugin`, `title` and `lifecycle` are what the registry draws the row from —
  // and `plugin` is what the management keys address: a mount that left it out
  // would put a blank row in `/plugins` whose `d` key targeted `undefined`.
  api.mount({
    uiId: 'text-filter.panel',
    plugin: api.name,
    title: 'text-filter',
    slot: 'panel',
    edge: 'right',
    render: () => h(Panel),
    lifecycle: 'active',
    pids: [],
  })
  api.status('text-filter.panel', 'active')

  return () => {
    // Take the stage out on unload. `removeAllFor` on the host does this too when
    // a plugin crashes, but a plugin that CAN clean up should — it keeps the
    // unload path independent of the host's safety net.
    api.modules.removeStage(PIPELINE, STAGE_ID)
    api.unmount('text-filter.panel')
  }
}
