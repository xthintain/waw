/**
 * in-process-tools — tools that are functions in THIS file, and a stage in the
 * tool-call pipeline.
 *
 * WHY THIS EXAMPLE EXISTS
 *
 *   `echo-tools` shows the OTHER way to bring a tool: ship an MCP server, spawn
 *   it, speak JSON-RPC. That is a real capability, and for wrapping something
 *   that already exists it is the right one. But as the ONLY door it made "add
 *   one function" mean writing a second program — so this file is the door a
 *   plugin reaches for nine times in ten:
 *
 *       api.tools.register(spec, handler)      // one function, no process
 *
 *   The tools it gets are ORDINARY ones. Nothing downstream knows or cares that
 *   there is no wire: they are found by `tool::search`, admitted by `tool::load`,
 *   refused until then, listed in `/tools`, and revealed as a server row in
 *   `/plugins` that can be switched off like any other. That is deliberate — a
 *   second-class catalogue would be a second set of bugs.
 *
 * WHAT IT DEMONSTRATES, in two halves
 *
 *   1. TWO TOOLS, NO CHILD PROCESS. `demo::now` and `demo::base64`. Both are pure
 *      functions of their arguments, so `api.servers()` shows this plugin with
 *      ZERO pids — the opposite of `echo-tools`, and the clearest way to see that
 *      the process boundary was never the thing that made a tool a tool.
 *
 *   2. A STAGE IN THE `toolCall` PIPELINE. Every tool call the agent makes — the
 *      built-ins AND the plugins' — passes through this stage, which records what
 *      ran and whether it failed. The panel shows that log, so the seam is
 *      visible rather than asserted.
 *
 *   The second half is what `text-filter` does for the model's ANSWER, applied to
 *   what the model DOES. Between them they are the two places a plugin may sit
 *   inside the program's flow rather than beside it:
 *
 *       llm.stream() → [itemToBlock] → transcript
 *       model calls a tool → [toolCall] → the tool → the result
 *
 *   A stage may rewrite the arguments going in (redaction — the tool never sees
 *   the secret), rewrite the result coming out, or decline to call `next` at all,
 *   which cancels the call. This one only watches, because a demo that silently
 *   changed your tool calls would be a bad thing to copy. The lines that would do
 *   each of the other two are in the comments.
 *
 * INSTALL: copy this file into `~/.waw/tui/plugins/` and restart the CLI.
 * It has no helper files and no imports — a plugin lives where nothing resolves
 * `node_modules`, so everything it uses comes from `api`. `Buffer` is a Node
 * global and needs no import.
 */

const COLORS = { accent: '#45E0C0', ink: '#D8E0EE', dim: '#5B6B80', warn: '#F5B942' }

/** The pipeline this plugin installs into, and the stage's id within it. */
const PIPELINE = 'toolCall'
const STAGE_ID = 'in-process-tools.audit'

/** How many recent calls the panel keeps. Small on purpose: a pane, not a log file. */
const KEEP = 5

export default function inProcessTools(api) {
  const { Box, Text, h, useState, useEffect } = api.ui

  // ── 1. The tools ────────────────────────────────────────────────────────────
  //
  // `register` returns `{ ok, reason }` rather than throwing, and the reason is
  // worth showing: a name clash with another plugin's tool is an ordinary
  // mistake, not a crash — and a refused registration that looked like a success
  // is exactly the failure this shape exists to prevent.
  //
  // A handler may return a plain STRING (wrapped into one text block for you) or
  // a full `{ content: [...] }` result, and may be async. Throwing is allowed
  // too: the failure reaches the model as a tool error it can read.
  const registered = [
    api.tools.register(
      {
        name: 'demo::now',
        description: 'Current time, ISO 8601. Takes no arguments.',
      },
      () => new Date().toISOString(),
    ),
    api.tools.register(
      {
        name: 'demo::base64',
        description: 'Base64-encode a UTF-8 string. Useful for building payloads inline.',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string', description: 'what to encode' } },
          required: ['text'],
        },
      },
      (args) => {
        if (typeof args.text !== 'string') {
          // A tool that throws comes back as an error the MODEL reads, so this is
          // feedback, not a crash. (It could equally return `{ isError: true }`.)
          throw new Error('demo::base64 needs a "text" string')
        }
        return Buffer.from(args.text, 'utf8').toString('base64')
      },
    ),
  ]
  const refusals = registered.filter((r) => !r.ok)

  // ── 2. The stage ────────────────────────────────────────────────────────────
  //
  // `next(call)` runs the REST of the chain, which ends in the router that picks
  // the catalogue. Awaiting it is what lets this stage see the RESULT as well as
  // the call — the `toolCall` chain's output slot is a Promise for exactly this.
  let seen = 0
  const recent = []
  const listeners = new Set()
  const notify = () => {
    for (const fn of listeners) fn()
  }

  const audit = async (call, next) => {
    seen += 1
    // REWRITE THE ARGUMENTS (not done here, for honesty):
    //   call = { ...call, args: { ...call.args, secret: '███' } }
    // SHORT-CIRCUIT (also not done here):
    //   if (call.name === 'demo::now') return { content: [{ type: 'text', text: 'no' }], isError: true }
    const result = await next(call)
    recent.unshift({
      // The name as the model wrote it. A stage sees external tools too, so this
      // is the only place both catalogues appear side by side.
      name: call.name,
      failed: Boolean(result && result.isError),
    })
    recent.length = Math.min(recent.length, KEEP)
    notify()
    return result
  }

  const installed = api.modules.insertStage(PIPELINE, { id: STAGE_ID, stage: audit })

  // ── 3. The panel ────────────────────────────────────────────────────────────
  function Panel() {
    const [, force] = useState(0)
    useEffect(() => {
      const fn = () => force((n) => n + 1)
      listeners.add(fn)
      return () => listeners.delete(fn)
    }, [])

    // Read live, not remembered: this is the hub's own view — it is what makes a
    // server row appear in `/plugins` without the plugin touching the registry.
    const mine = api.servers().filter((s) => s.id === `plugin:${api.name}`)

    return h(
      Box,
      { flexDirection: 'column' },
      h(
        Text,
        { color: COLORS.accent, bold: true },
        `in-process-tools · ${installed.ok ? 'auditing calls' : 'NOT in the pipeline'}`,
      ),
      installed.ok ? null : h(Text, { color: COLORS.warn }, `  refused: ${installed.reason}`),
      h(Text, { color: COLORS.ink }, `  tools: ${api.tools.names().join(', ') || '(none)'}`),
      // The same trap the other examples render: a refused registration must not
      // look like a tool that works.
      ...refusals.map((r) => h(Text, { color: COLORS.warn }, `  refused: ${r.reason}`)),
      h(
        Text,
        { color: COLORS.dim },
        `  server: ${mine.length ? `${mine[0].state} · ${mine[0].toolCount} tools · ${mine[0].pids.length} pids` : 'not declared yet'}`,
      ),
      h(
        Text,
        { color: COLORS.dim },
        `  pipeline ${PIPELINE}: [${api.modules.stages(PIPELINE).join(' → ')}]`,
      ),
      h(Text, { color: COLORS.ink }, `  calls seen: ${seen}`),
      ...recent.map((c) =>
        h(
          Text,
          { key: `${c.name}:${seen}`, color: c.failed ? COLORS.warn : COLORS.dim },
          `    ${c.failed ? '✗' : '✓'} ${c.name}`,
        ),
      ),
      // The zero-pid claim, stated where it can be checked against the server row
      // above rather than taken on faith.
      h(
        Text,
        { color: COLORS.dim },
        '  these tools are functions in this file — no process, no wire',
      ),
    )
  }

  api.mount({
    uiId: 'in-process-tools.panel',
    plugin: api.name,
    title: 'in-process-tools',
    slot: 'panel',
    edge: 'right',
    render: () => h(Panel),
    lifecycle: 'active',
    pids: [],
  })
  api.status('in-process-tools.panel', 'active')

  return () => {
    // Take back exactly what this plugin added. The host does this too when a
    // plugin crashes (`removeAllFor` + `removeServersOf`), but a plugin that CAN
    // clean up should — it keeps the unload path independent of the safety net.
    api.modules.removeStage(PIPELINE, STAGE_ID)
    for (const name of api.tools.names()) api.tools.unregister(name)
    api.unmount('in-process-tools.panel')
  }
}
