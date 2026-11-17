import type { AppState } from '../ui-state/reducer.js'
import type { ReactNode } from 'react'

import { Box, Text } from 'ink'

import type { Feed } from '../feed/feed.js'

import { theme } from '../theme.js'

import { ToolsShelf } from '../panes/ToolsShelf.js'

import { getUI } from '../plugin/registry.js'

import { Overlay } from '../plugin/Overlay.js'

import { PluginRegistry } from '../plugin/PluginRegistry.js'

import { formatPluginHelp } from '../plugin/help.js'

import {
  CONFIG_UI,
  MODEL_UI,
  MODULES_UI,
  PLUGIN_HELP_UI,
  PLUGIN_REGISTRY_UI,
  SESSIONS_UI,
  TOOLS_UI,
} from '../plugin/model.js'

import { SessionPicker } from './SessionPicker.js'

import { ConfigPanel } from '../config/ConfigPanel.js'

import { ModelPanel } from '../config/ModelPanel.js'

import { ModulesPanel, groupModules, looseModules } from '../config/ModulesPanel.js'

import type { PluginUICtx } from '../plugin/model.js'

import { resolveConfigDir } from '../config/index.js'

export function buildOverlayNode({
  state,
  feed,
  ctxFor,
  toolInventory,
  columns,
  termRows,
}: {
  state: AppState
  feed: Feed
  ctxFor: (uiId: string) => PluginUICtx
  toolInventory: ReturnType<NonNullable<Feed['toolInventory']>>
  columns: number | undefined
  /** Terminal height, for surfaces that paint a list (the resume picker). */
  termRows?: number
}): ReactNode {
  // Overlay: a fullscreen surface replaces the whole frame (Ink can't layer).
  let overlayNode = null
  if (state.overlay) {
    if (state.overlay === SESSIONS_UI) {
      // The picker fullscreen: the list is the question, and it needs rows.
      // Height budget = frame − overlay header/footer − the body's padding, so
      // the list scrolls inside the frame instead of pushing the footer off.
      overlayNode = (
        <Overlay
          title="resume"
          plugin="builtin"
          lifecycle="active"
          pids={[]}
          hints={[
            { keys: 'enter', label: 'open' },
            { keys: 'a', label: 'all directories' },
          ]}
        >
          <SessionPicker
            picker={state.sessionPicker}
            width={columns}
            maxRows={Math.max(3, (termRows ?? 24) - 8)}
          />
        </Overlay>
      )
    } else if (state.overlay === CONFIG_UI && state.config) {
      overlayNode = (
        <Overlay title="config" plugin="builtin" lifecycle="active" pids={[]}>
          <ConfigPanel state={state.config} />
        </Overlay>
      )
    } else if (state.overlay === MODEL_UI && state.model) {
      overlayNode = (
        <Overlay title="model" plugin="builtin" lifecycle="active" pids={[]}>
          <ModelPanel state={state.model} />
        </Overlay>
      )
    } else if (state.overlay === PLUGIN_REGISTRY_UI) {
      overlayNode = (
        <Overlay
          title="plugins"
          plugin="builtin"
          lifecycle="active"
          pids={[]}
          hints={[
            { keys: 'enter', label: 'open' },
            { keys: 'd', label: 'on/off' },
            { keys: 'x', label: 'remove' },
            { keys: 'r', label: 'reload' },
            { keys: 'a', label: 'add' },
            { keys: 'h', label: 'help' },
          ]}
        >
          <PluginRegistry
            plugins={state.plugins}
            servers={state.pluginServers}
            files={state.pluginFiles}
            cursor={state.registryCursor}
            notice={state.pluginNotice}
            add={state.registryAdd}
          />
        </Overlay>
      )
    } else if (state.overlay === MODULES_UI) {
      // Read LIVE from the feed rather than carried in state: the module set can
      // change while this is open (a plugin loads, a switch flips), and a copy
      // would show a program that is not the one running.
      const view = feed.modulesView?.()
      overlayNode = (
        <Overlay
          title="modules"
          plugin="builtin"
          lifecycle="active"
          pids={[]}
          hints={[{ keys: 'esc', label: 'close' }]}
        >
          {view ? (
            <ModulesPanel
              view={{
                via: view.via,
                reason: view.reason,
                groups: groupModules(view.modules, view.groups),
                loose: looseModules(view.modules, view.groups),
                // The cursor and the last refusal, so the row the user is on is
                // visible and a refused toggle says why. Both come from state
                // rather than the view: they are the session's, not the set's.
                cursorId: state.moduleOrder[state.modulesCursor],
                notice: state.modulesNotice,
              }}
            />
          ) : (
            <Text color={theme.dim}>{'this session has no module system'}</Text>
          )}
        </Overlay>
      )
    } else if (state.overlay === PLUGIN_HELP_UI) {
      // The SAME text `plugin::help` returns, so the model and the author read
      // one contract. Read live, like /modules: the servers listed are the ones
      // declared now, not when the overlay was written.
      const text = formatPluginHelp({
        configDir: resolveConfigDir(),
        servers: state.pluginServers.map((s) => ({
          id: s.id,
          state: s.state,
          toolCount: s.toolCount,
        })),
      })
      overlayNode = (
        <Overlay title="plugin help" plugin="builtin" lifecycle="active" pids={[]} navigate={false}>
          <Box flexDirection="column">
            {text.split('\n').map((line, i) => (
              // A blank line is written as a single space: Ink drops an empty
              // Text, which would silently collapse the paragraph breaks.
              <Text key={i} color={theme.dim}>
                {line || ' '}
              </Text>
            ))}
          </Box>
        </Overlay>
      )
    } else {
      const meta = state.plugins[state.overlay]
      const render = getUI(state.overlay)
      if (meta && render) {
        overlayNode = (
          <Overlay
            title={meta.title}
            plugin={meta.plugin}
            lifecycle={meta.lifecycle}
            pids={meta.pids}
          >
            {render(ctxFor(state.overlay))}
          </Overlay>
        )
      }
    }
  }

  if (state.overlay === TOOLS_UI) {
    overlayNode = (
      <Overlay
        title="tools"
        plugin="builtin"
        lifecycle="active"
        pids={[]}
        // Read-only list: no cursor, so no arrow hint — the footer must not
        // advertise a key with nothing behind it.
        navigate={false}
      >
        <ToolsShelf items={toolInventory} width={columns ? columns - 2 : undefined} />
      </Overlay>
    )
  }

  return overlayNode
}
