import { Box, Text } from 'ink'
import { registryRows } from './model.js'
import type { MountedUI, PluginFileRow, ServerRow } from './model.js'
import { LifecyclePill } from './Lifecycle.js'

/** State → pill colour. A failed server must not read like a healthy one. */
function stateColor(state: string): string {
  if (state === 'error') return '#F5B942'
  if (state === 'active') return '#45E0C0'
  return '#5B6B80'
}

/**
 * One tool server's row: identity, how it connects, where it is in its life.
 *
 * `—` for the slot column because this kind of plugin claims none — the same
 * mark design board 06 uses for `mcp-llm`. That blank is informative: it is how
 * the board distinguishes "a plugin with no UI" from "a plugin whose UI is
 * somewhere else on screen".
 */
function ServerRowView({ s, selected }: { s: ServerRow; selected: boolean }) {
  return (
    <Box flexDirection="column">
      <Box>
        <Text color={selected ? '#45E0C0' : '#5B6B80'}>{selected ? '› ' : '  '}</Text>
        <Text color={selected ? '#45E0C0' : '#D8E0EE'} bold={selected}>
          {s.name}
        </Text>
        <Text color="#5B6B80"> {'—'} </Text>
        <Text color={stateColor(s.state)}>{s.enabled ? s.state : 'off'}</Text>
        <Text color="#5B6B80"> {s.transport}</Text>
        {s.toolCount > 0 ? <Text color="#5B6B80"> · {s.toolCount} tools</Text> : null}
        {/* A config-declared server cannot be deleted from here, so it must not
            look like the others: the registry refuses, and the row says why. */}
        {s.origin === 'config' ? <Text color="#5B6B80"> · config</Text> : null}
        {s.pids.length > 0 ? (
          <Text color="#5B6B80">
            {' '}
            pid <Text color="#D8E0EE">{s.pids.join(',')}</Text>
          </Text>
        ) : null}
      </Box>
      {s.error ? (
        <Box>
          <Text color="#5B6B80"> </Text>
          <Text color="#F5B942">{s.error}</Text>
        </Box>
      ) : null}
    </Box>
  )
}

/**
 * The `/plugins` registry (design board 06) — the ecosystem at a glance.
 *
 * TWO sections, because the ecosystem holds two kinds of plugin and only one of
 * them draws anything. A UI plugin mounts into a slot and reports its PIDs; a
 * tool server (the MCP kind) has no surface at all, and is exactly the kind a
 * user most needs listed — a tool plugin that failed to start is invisible
 * everywhere else in the interface.
 *
 * The rows come from `registryRows`, the SAME list the reducer resolves the
 * cursor against. Drawing them from a second, locally-computed order would put
 * the marker one row off from the row a management key acts on.
 *
 * Purely presentational; the reducer owns the cursor and the actions.
 */
export function PluginRegistry({
  plugins,
  servers = [],
  files = [],
  cursor,
  notice,
  add = null,
}: {
  plugins: Record<string, MountedUI>
  servers?: ServerRow[]
  /** The plugin files the loader found. Only the ones NOT loaded get a row. */
  files?: PluginFileRow[]
  cursor: number
  /** Why the last key did nothing (a refusal worth showing), or null. */
  notice?: string | null
  /** The open `a` declaration line, or null when nothing is being typed. */
  add?: string | null
}) {
  const rows = registryRows(plugins, servers, files)
  const none = rows.length === 0
  // Which rows open a section. Computed from the FILTERED list, not from the
  // caller's arrays: `registryRows` drops loaded files, so `files[0]` would
  // label a row that is not there whenever the first file happens to be loaded.
  const offFiles = files.filter((f) => f.state !== 'loaded')
  return (
    <Box flexDirection="column">
      <Text color="#5B6B80">plugins — the host renders what each plugin reports</Text>
      {none ? (
        <Text color="#5B6B80"> (no plugins)</Text>
      ) : (
        rows.map((row, i) =>
          row.kind === 'ui' ? (
            <UIRowView key={row.ui.uiId} m={row.ui} selected={i === cursor} />
          ) : row.kind === 'file' ? (
            <Box key={`off:${row.file.name}`} flexDirection="column">
              {offFiles[0] === row.file ? <Text color="#5B6B80">switched off / broken</Text> : null}
              <FileRowView f={row.file} selected={i === cursor} />
            </Box>
          ) : (
            // The section label rides on the FIRST server row, so the sections
            // stay legible without a second pass over the list.
            <Box key={row.server.id} flexDirection="column">
              {servers[0] === row.server ? <Text color="#5B6B80">tool servers</Text> : null}
              <ServerRowView s={row.server} selected={i === cursor} />
            </Box>
          ),
        )
      )}
      {add !== null && add !== undefined ? (
        // The grammar is shown NEXT TO the line, not only in the docs: this is the
        // one prompt where the user has to know the shape before they can type it.
        <Box marginTop={1}>
          <Text color="#45E0C0">add </Text>
          <Text color="#5B6B80">id command [args…]</Text>
          <Text color="#D8E0EE"> ❯ {add}</Text>
          <Text color="#45E0C0">▊</Text>
        </Box>
      ) : null}
      {notice ? (
        <Box marginTop={1}>
          <Text color="#F5B942">{notice}</Text>
        </Box>
      ) : null}
    </Box>
  )
}

/** One mounted UI's row: what it claims, where it lives, what it reports. */
function UIRowView({ m, selected }: { m: MountedUI; selected: boolean }) {
  return (
    <Box flexDirection="column">
      <Box>
        <Text color={selected ? '#45E0C0' : '#5B6B80'}>{selected ? '› ' : '  '}</Text>
        <Text color={selected ? '#45E0C0' : '#D8E0EE'} bold={selected}>
          {m.plugin}
        </Text>
        <Text color="#5B6B80">
          {' '}
          {m.title} [{m.slot}]
        </Text>
        <LifecyclePill lifecycle={m.lifecycle} />
        {m.pids.length > 0 ? (
          <Text color="#5B6B80">
            {' '}
            pid <Text color="#D8E0EE">{m.pids.join(',')}</Text>
          </Text>
        ) : null}
      </Box>
    </Box>
  )
}

/**
 * One plugin FILE that is not in force: switched off, or failed to load.
 *
 * The row exists for the reason the whole lifecycle rework exists — a plugin that
 * mounts nothing has no other row anywhere, so without this the `d` key would
 * hide the very thing it acted on. It reports the loader's own word (`off` /
 * `failed`) rather than a state inferred here, and shows the loader's reason when
 * there is one, because "failed" without a why is a message nobody can act on.
 */
function FileRowView({ f, selected }: { f: PluginFileRow; selected: boolean }) {
  return (
    <Box flexDirection="column">
      <Box>
        <Text color={selected ? '#45E0C0' : '#5B6B80'}>{selected ? '› ' : '  '}</Text>
        <Text color={selected ? '#45E0C0' : '#D8E0EE'} bold={selected}>
          {f.name}
        </Text>
        <Text color={f.state === 'failed' ? '#F5B942' : '#5B6B80'}>
          {' '}
          {f.state === 'failed' ? 'failed' : 'off'}
        </Text>
        <Text color="#5B6B80"> · d {f.state === 'failed' ? 'retries' : 'loads it'}</Text>
      </Box>
      {f.reason ? (
        <Box>
          <Text color="#5B6B80"> </Text>
          <Text color="#F5B942">{f.reason}</Text>
        </Box>
      ) : null}
    </Box>
  )
}
