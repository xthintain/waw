/**
 * echo-tools — a plugin that brings its own TOOLS, and a panel that shows what
 * happened to them.
 *
 * WHAT IT DEMONSTRATES
 *
 *   · a plugin owning a tool server   it declares `echo-tools` (a real child
 *     process, `echo-mcp-server.mjs`, shipped next to this file) with
 *     `autoLoad`, so the server is already running when the CLI finishes booting.
 *   · search → load → call            its three tools are catalogued at boot, so
 *     `tool::search` finds them; `tool::load` is what admits them to the run and
 *     makes them callable. That split is the context budget, and this plugin is
 *     the smallest thing that exercises it end to end.
 *   · a panel that reports the truth  the panel draws the LIVE server state
 *     (`api.servers()`), not a copy it keeps: idle → active, and the tool count
 *     the hub actually catalogued.
 *
 * `api.addServer` writes a declaration in the program's own store
 * (`<configDir>/plugins.json`, `origin: 'local'`), so it shows up in `/plugins`
 * and `/tools` like any other server, and the registry can switch it off or drop
 * it afterwards.
 *
 * NO SDK IMPORT in the server, on purpose: a plugin file lives in the user's
 * config directory, where nothing resolves `@modelcontextprotocol/sdk`. See the
 * header of `echo-mcp-server.mjs`.
 *
 * INSTALL: copy `echo-tools.mjs` AND `echo-mcp-server.mjs` into
 * `~/.waw/tui/plugins/` and restart the CLI. They must stay together — the
 * plugin resolves its server relative to its own file.
 */
import { fileURLToPath } from 'node:url'

const COLORS = { accent: '#45E0C0', ink: '#D8E0EE', dim: '#5B6B80', warn: '#F5B942' }

/** The tools this plugin's server offers — the plugin ships them, so it knows. */
const OFFERS = [
  { name: 'echo_text', what: '原样返回文本' },
  { name: 'count_words', what: '词数 / 字符数' },
  { name: 'now', what: '当前时间' },
]

const SERVER_ID = 'echo-tools'

function stateColor(state) {
  if (state === 'active') return COLORS.accent
  if (state === 'error') return COLORS.warn
  if (state === 'done') return '#4ADE80'
  return COLORS.dim
}

export default async function echoTools(api) {
  const { Box, Text, h } = api.ui

  // The server lives beside this file; `import.meta.url` is the only way to find
  // it that survives being copied into the user's plugin directory.
  const serverPath = fileURLToPath(new URL('./echo-mcp-server.mjs', import.meta.url))

  const declared = await api.addServer({
    id: SERVER_ID,
    name: SERVER_ID,
    transport: 'stdio',
    // `process.execPath` is the node running the CLI: no PATH assumptions, and it
    // cannot pick up a different runtime than the one the host is on.
    command: process.execPath,
    args: [serverPath],
    autoLoad: true,
  })

  /** The mounted panel: the server's live row, then what the tools are for. */
  function ToolsPanel() {
    const row = api.servers().find((s) => s.id === SERVER_ID)
    const state = row ? (row.enabled ? row.state : 'off') : 'not declared'
    return h(
      Box,
      { flexDirection: 'column', paddingX: 1 },
      h(
        Box,
        {},
        h(Text, { color: COLORS.accent }, '◆ '),
        h(Text, { color: COLORS.ink, bold: true }, 'echo-tools'),
        h(Text, { color: stateColor(row?.state ?? 'idle') }, `  [${state}]`),
      ),
      h(
        Text,
        { color: COLORS.dim },
        row ? `${row.transport} · ${row.toolCount} tools · ${row.origin}` : 'declaration refused',
      ),
      // A refusal is the interesting failure here (an id already declared), and a
      // silent panel would hide it.
      declared.ok ? null : h(Text, { color: COLORS.warn }, `  ${declared.reason}`),
      !row?.enabled && row ? h(Text, { color: COLORS.warn }, '  switched off in /plugins') : null,
      row?.error ? h(Text, { color: COLORS.warn }, `  ${row.error}`) : null,
      h(Box, { marginTop: 1 }),
      h(Text, { color: COLORS.dim }, 'tools it offers'),
      ...OFFERS.map((t) =>
        h(
          Text,
          { key: t.name },
          h(Text, { color: COLORS.ink }, `  · ${t.name} `),
          h(Text, { color: COLORS.dim }, t.what),
        ),
      ),
      h(Box, { marginTop: 1 }),
      h(Text, { color: COLORS.dim }, '模型侧：tool::search 查到 → tool::load 加载 → 才能调用'),
      h(Text, { color: COLORS.dim }, '/tools 与 /plugins 都能看到这台服务器'),
    )
  }

  api.mount({
    uiId: 'echo-tools.panel',
    plugin: 'echo-tools',
    title: 'echo-tools · panel',
    slot: 'panel',
    edge: 'right',
    // Not `boot`: by the time this runs, the declaration is already in.
    lifecycle: 'active',
    // No child PIDs here — the SERVER is the child, and it is the hub's to
    // report, not this plugin's. A UI plugin that spawns its own process would
    // list it here (see the plugin API's `status`).
    pids: [],
    render: () => h(ToolsPanel, {}),
  })

  return () => api.unmount('echo-tools.panel')
}
