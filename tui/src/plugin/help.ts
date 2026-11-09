/**
 * The plugin ecosystem's own help — the contract a plugin is written against.
 *
 * ONE source, TWO readers: the built-in tool `plugin::help` (what the MODEL asks
 * when it is unsure how a plugin works) and the `h` view inside `/plugins` (what
 * a PERSON reads when writing one). They are the same text on purpose — a help
 * that told the model one thing and the author another would be two contracts,
 * and the second one would be wrong first.
 *
 * WHY THE API IS LISTED AS DATA
 *
 * A hand-written list of method names is stale the moment `PluginApi` grows one,
 * and a help text that omits a capability is worse than none: an author concludes
 * the capability does not exist. So the surface is DATA (`PLUGIN_API_SURFACE`,
 * each entry carrying machine-checkable key paths), and `help.test.ts` walks every
 * path against a REAL `createPluginApi(...)` — a documented name that is not on
 * the object fails the test rather than quietly misleading a reader. This is the
 * same lock `websearch-core` uses for its environment variables.
 */

/** One documented capability: what to write, and the key path that must exist. */
export interface ApiEntry {
  /** What the author types. */
  sig: string
  /** What it does. */
  note: string
  /** Dotted paths, resolved against a real `PluginApi` by the test. `[]` = prose only. */
  keys: string[]
}

export interface ApiGroup {
  group: string
  entries: ApiEntry[]
}

/**
 * The whole surface `api` hands a plugin, grouped as an author meets it.
 *
 * Deliberately exhaustive about what is NOT there, too: the API is read-only
 * about other plugins, and an author who expects a `disable()` will otherwise
 * spend an afternoon looking for it.
 */
export const PLUGIN_API_SURFACE: ApiGroup[] = [
  {
    group: 'identity',
    entries: [
      { sig: 'api.name', note: 'the plugin file’s name, without `.plugin.mjs`', keys: ['name'] },
      {
        sig: 'api.capabilities',
        note: 'which halves this process wires: { tools, modules, servers, ui, extras } — desktop splits kernel (host) and UI (browser)',
        keys: ['capabilities', 'capabilities.tools', 'capabilities.ui'],
      },
    ],
  },
  {
    group: 'ui — build a view without importing anything',
    entries: [
      { sig: 'api.ui.Box', note: 'ink’s box primitive', keys: ['ui.Box'] },
      { sig: 'api.ui.Text', note: 'ink’s text primitive', keys: ['ui.Text'] },
      {
        sig: 'api.ui.h',
        note: 'React’s createElement — a `.mjs` plugin has no JSX',
        keys: ['ui.h'],
      },
      {
        sig: 'api.ui.useState · useEffect · useRef',
        note: 'the three hooks a panel realistically needs',
        keys: ['ui.useState', 'ui.useEffect', 'ui.useRef'],
      },
    ],
  },
  {
    group: 'surfaces — claim and report your own UI',
    entries: [
      {
        sig: 'api.mount(req)',
        note: 'claim a surface: { uiId, plugin, title, slot, edge?, render, lifecycle, pids? }',
        keys: ['mount'],
      },
      {
        sig: 'api.status(uiId, lifecycle, pids?)',
        note: 'report your own lifecycle — the host does NOT watch you, so silence reads as `boot`',
        keys: ['status'],
      },
      { sig: 'api.unmount(uiId)', note: 'give the surface back', keys: ['unmount'] },
    ],
  },
  {
    group: 'tools — implementation as a function in your file',
    entries: [
      {
        sig: 'api.tools.register(spec, handler)',
        note: 'declare an in-process tool; returns { ok, reason? } and REFUSES rather than throwing',
        keys: ['tools.register'],
      },
      {
        sig: 'api.tools.unregister(name)',
        note: 'withdraw one you registered. Idempotent',
        keys: ['tools.unregister'],
      },
      {
        sig: 'api.tools.names()',
        note: 'the names you currently offer, in order',
        keys: ['tools.names'],
      },
    ],
  },
  {
    group: 'servers — implementation as a separate program',
    entries: [
      { sig: 'api.servers()', note: 'the ecosystem’s servers, read-only', keys: ['servers'] },
      {
        sig: 'api.addServer(draft)',
        note: 'declare a tool server you bring with you (an MCP process), so its tools are searched and loaded like anyone’s',
        keys: ['addServer'],
      },
    ],
  },
  {
    group: 'modules — sit IN the pipeline, not beside it',
    entries: [
      {
        sig: 'api.modules.modules()',
        note: 'every module the program is built from',
        keys: ['modules.modules'],
      },
      {
        sig: 'api.modules.isEnabled(id)',
        note: 'is one present AND on',
        keys: ['modules.isEnabled'],
      },
      {
        sig: 'api.modules.get<T>(id)',
        note: 'a module’s `api`, or undefined. Still resolves after it is switched off — check `isEnabled` before acting',
        keys: ['modules.get'],
      },
      {
        sig: 'api.modules.insertStage(pipeline, spec)',
        note: 'place a stage: { id, at?, stage }. Returns a refusal, and the host REMEMBERS it so `/plugins` shows it',
        keys: ['modules.insertStage'],
      },
      {
        sig: 'api.modules.removeStage(pipeline, id)',
        note: 'take your stage out. Idempotent',
        keys: ['modules.removeStage'],
      },
      {
        sig: 'api.modules.stages(pipeline)',
        note: 'what a pipeline holds, in order',
        keys: ['modules.stages'],
      },
      {
        sig: 'api.modules.declare(spec)',
        note: 'declare a MODULE you bring: { id, summary, needs?, owns?, api?, init?, start?, dispose? }. `owns` is how your tools/pipelines/prompt sections get gated — the kernel never learns their names. Removed on unload',
        keys: ['modules.declare'],
      },
    ],
  },
  {
    group: 'prompt — instructions you contribute',
    entries: [
      {
        sig: 'api.prompt.section(id, text | null)',
        note: 'add or (with null) withdraw a named prompt block. Sections are assembled per run, so an edit reaches the next one',
        keys: ['prompt.section'],
      },
      {
        sig: 'api.prompt.sections()',
        note: 'every section currently contributing, including the project’s own `agents`',
        keys: ['prompt.sections'],
      },
    ],
  },
  {
    group: 'state — yours, across restarts',
    entries: [
      {
        sig: 'api.store.get(key) · set(key, value) · delete(key) · all()',
        note: 'a JSON key/value shelf in your plugin directory (`.state/<name>.json`); async. Write failures come back as { ok: false, reason }',
        keys: ['store.get', 'store.set', 'store.delete', 'store.all'],
      },
    ],
  },
  {
    group: 'time — timers that die with you',
    entries: [
      {
        sig: 'api.timers.timeout(fn, ms) · interval(fn, ms)',
        note: 'both return a cancel function and are CLEARED on unload. A bare setInterval in your file outlives the plugin — use these',
        keys: ['timers.timeout', 'timers.interval'],
      },
    ],
  },
  {
    group: 'observe — the run, while it happens',
    entries: [
      {
        sig: 'api.events.on(type, fn)',
        note: 'observe one event type (or `*`); returns an unsubscribe function. Observation only — rewriting a frame is the `eventOut` pipeline',
        keys: ['events.on'],
      },
    ],
  },
  {
    group: 'context — what this session is',
    entries: [
      {
        sig: 'api.llm.info()',
        note: 'the live model: { model, provider?, wireFormat? }, or null when the host has none',
        keys: ['llm.info'],
      },
      {
        sig: 'api.session.info()',
        note: 'this session: { sessionId?, title?, messages }, or null when the host has no session',
        keys: ['session.info'],
      },
    ],
  },
  {
    group: 'desktop browser half — same file, capabilities.extras',
    entries: [
      {
        sig: 'api.ui.replace(slotId, render, { order?, when? })',
        note: 'render INSTEAD OF a shell region. Lower order wins; a later registration must use a smaller order to take over',
        keys: [],
      },
      {
        sig: 'api.ui.wrap(slotId, render, { order?, when? })',
        note: 'receive the default as render({ children }) and decorate it. First registered is outermost',
        keys: [],
      },
      {
        sig: 'api.ui.before · after(slotId, render, { when? })',
        note: 'add siblings around a region without replacing it',
        keys: [],
      },
      {
        sig: 'api.ui.hide(slotId, { when? })',
        note: 'make a region not exist. Highest priority — wins over replace/wrap',
        keys: [],
      },
      {
        sig: 'api.ui.slots()',
        note: 'every stable slot id (app, sidebar, chat, settings.…, stage.…, dialog.…) — the catalogue is the contract',
        keys: [],
      },
      {
        sig: 'api.css.add(css, { when? }) · set(key, css, { when? })',
        note: 'inject a stylesheet; set() is a named upsert. Both are removed as a whole when the plugin unloads',
        keys: [],
      },
      {
        sig: 'api.css.remove(key?) · tokens(vars, { when? })',
        note: 'drop one sheet or all of yours; tokens() writes --* custom properties on :root',
        keys: [],
      },
      {
        sig: 'api.settings.get(id) · all() · set(id, value) · subscribe(fn)',
        note: 'your own persisted settings — the same record your settingsSection writes. onChange is NOT replayed, so read get() at startup',
        keys: [],
      },
      {
        sig: 'api.open(uiId) · close(uiId)',
        note: 'show/hide a surface you mounted. Closing keeps it mounted (hidden), so local component state survives the next open',
        keys: [],
      },
      {
        sig: 'api.settingsSection({ title, fields, render? })',
        note: 'declare a settings section; its fields persist under waw:plugin:settings:{pluginId} and their `default` feeds `when` before the user changes anything',
        keys: [],
      },
      {
        sig: 'api.backgrounds.add(images) · remove(id) · current() · set(selection)',
        note: 'contribute background images and read/write the live selection',
        keys: [],
      },
      {
        sig: 'api.command({ id, keys?, run }) · api.slash(command)',
        note: 'palette command / composer slash command. A module-level `export const slash = [...]` is preferred: it survives the plugin factory not having run yet',
        keys: [],
      },
      {
        sig: 'when: <settingId> | { setting, equals | notEquals | oneOf | truthy }',
        note: 'gate ANY ui/css contribution on your own settings; it is evaluated on read, so it uses the persisted value as soon as your factory runs (plugins boot asynchronously, so a reload may show the default shell for a frame)',
        keys: [],
      },
    ],
  },
]
/**
 * The named pipelines a stage may be inserted into.
 *
 * Must stay equal to `PIPELINE_LIST` in `core/pipeline-names.ts` — a parity test
 * asserts the two sets are identical, because this is the list an author reads
 * and that one is the list the bridge resolves against. A name here that the
 * build does not have is a refused insert the author cannot explain.
 */
export const PLUGIN_PIPELINES: { name: string; note: string }[] = [
  {
    name: 'itemToBlock',
    note: 'what the model SAID — an LLM stream item in, a renderable block out (drop or annotate before it lands)',
  },
  { name: 'toolCall', note: 'what the model DID — name + args in, the tool result out' },
  {
    name: 'inputEnrich',
    note: 'a user turn on its way in — add prompt text, attachments or recalled context',
  },
  {
    name: 'promptBuild',
    note: 'base instructions + named sections → the final system prompt (add or drop sections)',
  },
  {
    name: 'turnStart',
    note: 'before each model turn — inject a reminder, a wake message or a plan step into the history',
  },
  {
    name: 'toolApproval',
    note: 'one tool call → detect / allow / deny / ask (a policy, not a prompt)',
  },
  {
    name: 'compactionPolicy',
    note: 'context usage + limit → skip / soft / hard (when to compact, and how hard)',
  },
  {
    name: 'turnEnd',
    note: 'one turn is over — memory writes, plan advance, titles, observability (observational: cannot change the transcript)',
  },
  {
    name: 'runEnd',
    note: 'the whole run is over — rounds, tool calls, duration, and why it stopped or failed',
  },
  {
    name: 'continuation',
    note: 'after a turn with no tool calls — continue or stop, and what to inject (goal / pursuit / queue)',
  },
  {
    name: 'wakeInject',
    note: 'before a run starts — inject a message from background work (finished subagent, due schedule)',
  },
  {
    name: 'eventOut',
    note: 'the event outlet — filter, rewrite or observe every frame; return null drops it',
  },
]

/** The slots, edges and lifecycle values a mount may use. */
export const PLUGIN_MOUNT_VALUES = [
  { name: 'slot', values: 'panel · overlay · action (desktop) · topbar (tui)' },
  { name: 'edge', values: 'left · right · bottom (only meaningful for `panel`)' },
  { name: 'lifecycle', values: 'boot · active · done · error' },
]

/**
 * A minimal plugin that runs as-is.
 *
 * Kept honest by a test that writes it to a temp file and imports it — a skeleton
 * that does not parse is a trap for the reader who copies it first.
 */
export const PLUGIN_SKELETON = `// my.plugin.mjs — save into <configDir>/plugins/ and restart the CLI.
// The '.plugin.mjs' suffix is what marks it as a plugin; anything else in the
// directory is treated as a file the plugin brought with it.
export default function myPlugin(api) {
  const { h, Box, Text } = api.ui

  // A tool whose implementation is this function. No second process, no protocol.
  // It is an ORDINARY tool: found by tool::search, refused until tool::load.
  api.tools.register(
    {
      name: 'my::hello',
      description: 'Say hello to someone.',
      inputSchema: {
        type: 'object',
        properties: { who: { type: 'string', description: 'a name' } },
        required: ['who'],
      },
    },
    // A string is the one-text-block case; returning it wrapped works too.
    async (args) => \`hello, \${args.who}\`,
  )

  // A surface. The host does not watch you, so report your own lifecycle.
  api.mount({
    uiId: 'my.panel',
    plugin: api.name,
    title: 'my plugin',
    slot: 'panel',
    edge: 'right',
    lifecycle: 'active',
    pids: [],
    render: () => h(Box, null, h(Text, null, 'hello from a plugin')),
  })
  api.status('my.panel', 'active')

  // Desktop browser half only (capabilities.extras): restyle/replace the shell,
  // but only while the user's own setting says so. Guarded, so the same file
  // still runs unchanged on tui-host where api.ui.hide does not exist.
  if (api.capabilities.extras && typeof api.ui.hide === 'function') {
    api.settingsSection({
      title: 'my plugin',
      fields: [
        { id: 'compactSidebar', label: 'Compact sidebar', kind: 'toggle', default: false },
      ],
    })
    api.ui.hide('sidebar', { when: 'compactSidebar' })
    api.css.set('skin', '.sidebar { --row-height: 26px }', { when: 'compactSidebar' })
  }

  // Optional but good manners: give back exactly what you took. The host also
  // does this when a plugin crashes — this keeps the unload path independent of
  // the safety net.
  return () => {
    for (const name of api.tools.names()) api.tools.unregister(name)
    api.unmount('my.panel')
  }
}
`

/** Everything static, in one string. `formatPluginHelp` wraps it with live facts. */
export function pluginContractText(): string {
  const lines: string[] = []

  lines.push('a plugin is ONE file, `<name>.plugin.mjs`, in `<configDir>/plugins/`.')
  lines.push('  the suffix is the discovery marker: it exists so a plugin can ship OTHER files')
  lines.push('  beside itself (a helper module, an MCP server) without the loader mistaking')
  lines.push('  them for broken plugins. relative imports work; `node_modules` does NOT resolve.')
  lines.push('  your default export is a factory called ONCE with `api`; return a dispose')
  lines.push('  function if you have something to give back.')
  lines.push('')
  lines.push('a plugin that outgrows one file may be a DIRECTORY instead:')
  lines.push('  <configDir>/plugins/<name>/plugin.json  →  { "entry": "./index.mjs" }')
  lines.push('  the directory name is the plugin name; the entry may import helpers beside')
  lines.push('  itself, and `entry` may not point outside the package. a `<name>.plugin.mjs`')
  lines.push('  file of the same name wins over the directory.')
  lines.push('')
  lines.push('a plugin that throws at load is REPORTED, not swallowed — the failure line names')
  lines.push('the file. so "no row in /plugins" is a real finding, not a silent no-op.')
  lines.push('')

  lines.push('the api — everything you are handed, and nothing else:')
  for (const group of PLUGIN_API_SURFACE) {
    lines.push(`  ${group.group}`)
    for (const e of group.entries) lines.push(`    ${e.sig}`, `      ${e.note}`)
  }
  lines.push('')
  lines.push('  it is READ-ONLY about other plugins: you may place YOURSELF in a chain and')
  lines.push('  take yourself out, and ask what modules exist — you cannot toggle, reorder or')
  lines.push('  remove anything you did not add. that stays the user’s call, from the registry.')
  lines.push('')
  lines.push('desktop browser half (api.capabilities.extras) — the shell is open:')
  lines.push('  api.ui.replace / wrap / before / after / hide over stable slot ids, and')
  lines.push('  api.css.add / set / remove / tokens for styles. Both are removed as a whole')
  lines.push('  when your plugin is switched off.')
  lines.push('  gate ANY of them on YOUR OWN setting, so the user decides whether it applies:')
  lines.push("    api.ui.hide('sidebar', { when: 'compactSidebar' })")
  lines.push("    api.css.set('skin', '…', { when: { setting: 'theme', equals: 'neon' } })")
  lines.push('  `when` is evaluated on read — it uses the persisted value as soon as your')
  lines.push('  factory runs, survives reloads, and flips live when the setting changes.')
  lines.push('  api.settings.get/all reads the record; onChange is NOT replayed, so read')
  lines.push('  get() at startup.')
  lines.push('')

  lines.push('mount values:')
  for (const v of PLUGIN_MOUNT_VALUES) lines.push(`  ${v.name}: ${v.values}`)
  lines.push('')
  lines.push('pipelines a stage may go into:')
  for (const p of PLUGIN_PIPELINES) lines.push(`  ${p.name} — ${p.note}`)
  lines.push('')

  lines.push('how your tools become callable:')
  lines.push('  registering does NOT make a tool callable. extension tools are gated:')
  lines.push('    tool::search <word>     → finds yours by brief')
  lines.push('    tool::load <name>       → admits it for the run')
  lines.push('    <call it>               → a real function-call')
  lines.push('  this gate is the design, not an oversight — it is a context budget.')
  lines.push('')

  lines.push('failures are REFUSALS, not exceptions:')
  lines.push('  register / insertStage / addServer return { ok: false, reason } so a plugin that')
  lines.push('  cannot take its place can say so in its own panel instead of failing to load.')
  lines.push('  a name clash with another plugin is the ordinary case — a message, not a crash.')
  lines.push('  refused stages are remembered by the host and shown in /plugins, so a plugin')
  lines.push('  that silently did nothing is visible rather than looking like it worked.')
  lines.push('')

  lines.push('a minimal plugin that runs as-is:')
  for (const l of PLUGIN_SKELETON.split('\n')) lines.push(l ? `  ${l}` : '')

  return lines.join('\n')
}

/** The static contract, plus the facts that are only true right now. */
export function formatPluginHelp(live: {
  configDir: string
  /** The tool servers the ecosystem currently knows, as `/plugins` draws them. */
  servers: { id: string; state: string; toolCount: number }[]
}): string {
  const lines: string[] = []
  lines.push('plugin::help — how to write a waw-tui plugin')
  lines.push('')
  lines.push('where plugins load from RIGHT NOW:')
  lines.push(`  ${live.configDir}`)
  if (live.servers.length) {
    lines.push('')
    lines.push('tool servers currently declared:')
    for (const s of live.servers) lines.push(`  ${s.id} — ${s.state} · ${s.toolCount} tools`)
  } else {
    lines.push('  (no tool servers declared yet)')
  }
  lines.push('')
  lines.push(pluginContractText())
  return lines.join('\n')
}
