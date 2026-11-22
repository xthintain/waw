import type { AppState } from '../ui-state/reducer.js'
import type { ReactNode } from 'react'

import { Text } from 'ink'

import type { Feed } from '../feed/feed.js'

import { theme } from '../theme.js'

import { ToolsShelf } from '../panes/ToolsShelf.js'

import { getUI } from '../plugin/registry.js'

import { Overlay } from '../plugin/Overlay.js'

import { HelpPane } from '../plugin/HelpPane.js'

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
  /** Rows left for panel CONTENT: frame − header − footer − the body's padding. */
  const maxRows = termRows === undefined ? undefined : Math.max(1, termRows - 4)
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
          rows={termRows}
          columns={columns}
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
        <Overlay
          title="config"
          plugin="builtin"
          lifecycle="active"
          pids={[]}
          rows={termRows}
          columns={columns}
          // The provider picker is a text field: its letters filter, they are
          // not the panel's management keys, so the footer changes with it.
          closeLabel={state.config.picker ? 'back' : 'close'}
          hints={
            state.config.picker
              ? [{ keys: 'enter', label: 'use' }]
              : [
                  { keys: 'enter', label: 'switch' },
                  { keys: 'a', label: 'add' },
                  { keys: 'x', label: 'remove' },
                  { keys: 's', label: 'save' },
                ]
          }
        >
          <ConfigPanel state={state.config} />
        </Overlay>
      )
    } else if (state.overlay === MODEL_UI && state.model) {
      overlayNode = (
        <Overlay
          title="model"
          plugin="builtin"
          lifecycle="active"
          pids={[]}
          rows={termRows}
          columns={columns}
          hints={[
            { keys: 'enter', label: 'use' },
            { keys: 'type', label: 'filter' },
          ]}
        >
          <ModelPanel state={state.model} maxRows={maxRows} />
        </Overlay>
      )
    } else if (state.overlay === PLUGIN_REGISTRY_UI) {
      overlayNode = (
        <Overlay
          title="plugins"
          plugin="builtin"
          lifecycle="active"
          pids={[]}
          rows={termRows}
          columns={columns}
          // While the add line is open the management keys are TEXT, so the
          // footer stops advertising them and names the two that still act.
          closeLabel={state.registryAdd !== null ? 'cancel' : 'close'}
          // Arrows do not move a cursor while the line is being typed.
          navigate={state.registryAdd === null}
          hints={
            state.registryAdd !== null
              ? [{ keys: 'enter', label: 'add server' }]
              : [
                  { keys: 'enter', label: 'open' },
                  { keys: 'd', label: 'on/off' },
                  { keys: 'x', label: 'remove' },
                  { keys: 'r', label: 'reload' },
                  { keys: 'a', label: 'add' },
                  { keys: 'h', label: 'help' },
                ]
          }
        >
          <PluginRegistry
            plugins={state.plugins}
            servers={state.pluginServers}
            files={state.pluginFiles}
            cursor={state.registryCursor}
            notice={state.pluginNotice}
            add={state.registryAdd}
            maxRows={maxRows}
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
          rows={termRows}
          columns={columns}
          hints={[{ keys: 'enter', label: 'toggle' }]}
        >
          {view ? (
            <ModulesPanel
              maxRows={maxRows}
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
        <Overlay
          title="plugin help"
          plugin="builtin"
          lifecycle="active"
          pids={[]}
          rows={termRows}
          columns={columns}
          navigate={false}
          closeLabel="back"
          hints={[
            { keys: '↑↓', label: 'scroll' },
            { keys: 'pgup/pgdn', label: 'page' },
          ]}
        >
          <HelpPane
            text={text}
            width={columns === undefined ? undefined : Math.max(20, columns - 4)}
            rows={maxRows}
            offset={state.helpOffset}
          />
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
            rows={termRows}
            columns={columns}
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
        rows={termRows}
        hints={[{ keys: 'type', label: 'to filter' }]}
      >
        <ToolsShelf
          items={toolInventory}
          width={columns ? columns - 2 : undefined}
          query={state.toolsQuery}
          cursor={state.toolsCursor}
          maxRows={maxRows}
        />
      </Overlay>
    )
  }

  return overlayNode
}
