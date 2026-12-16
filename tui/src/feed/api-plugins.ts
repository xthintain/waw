import { toServerRow } from '../plugin/server-row.js'

import {
  installSkill,
  removeSkillDir,
  resolveClawhubSkill,
  resolveGithubSkill,
  searchSkillMarket,
} from '../plugin-hub/skill-book/index.js'

import { buildToolInventory } from '../input/toolIndex.js'

import { createToolHandle } from '../plugin/tool-handle.js'

import type { ModuleRegistry } from '../core/registry.js'

import type { ModuleGroupSpec } from '../core/bootstrap.js'

import type { Connectors } from '../core/connectors.js'

import { staticModuleFallback } from '../core/modules/builtin.js'

import { compactToTarget, tokenCount } from '../agent/context.js'

import { compressContextExtractively } from '../agent/context-summary.js'

import { normalizeAssistantMarkdown } from '../lib/normalize-markdown.js'

import { createNotice, noticeMetaBlock } from '../agent/notice.js'
import type { Feed } from './types.js'

import type { FeedCtx } from './api-context.js'

export function pluginsApi(
  ctx: FeedCtx,
): Pick<
  Feed,
  | 'moduleApi'
  | 'isModuleEnabled'
  | 'pluginServers'
  | 'toolInventory'
  | 'pluginModules'
  | 'pluginServices'
  | 'pluginTools'
  | 'dropPluginStages'
  | 'dropPluginServers'
  | 'pruneOrphanPluginServers'
  | 'registerBuiltinModules'
  | 'adoptModules'
  | 'modulesView'
  | 'connectors'
  | 'setModuleEnabled'
  | 'addPlugin'
  | 'pluginMarketSearch'
  | 'pluginResolveSkill'
  | 'pluginInstallSkill'
  | 'managePlugin'
> {
  return {
    pluginServers() {
      return ctx.kernel.plugins.status().map(toServerRow)
    },
    toolInventory() {
      return buildToolInventory({
        // The registry's list IS what the run advertises, so a tool appearing
        // here is callable right now — not merely declared somewhere.
        //
        // Through the GATE, so the inventory and the advertise path agree: a tool
        // whose module is off is neither offered to the model nor listed here.
        // They disagreed before — `/modules` read `shell off` while this listed
        // `shell::exec`, 7 of 7 — and an inventory that contradicts the switch is
        // worse than no inventory, because it is the screen a user checks.
        tools: ctx.kernel.registry.list().filter((t) => ctx.kernel.toolGate.offers(t.name)),
        servers: ctx.kernel.plugins.status().map(toServerRow),
      })
    },
    pluginModules(name) {
      // The bridge is the ctx.kernel's, so a plugin's inserts land in the chains the
      // RUNNER will use — not in a copy that only the plugin can see.
      return ctx.kernel.moduleBridge.handle(name)
    },
    pluginServices() {
      return {
        prompt: {
          section: (id, text) => {
            if (text === null) ctx.kernel.pluginPromptSections.delete(id)
            else ctx.kernel.pluginPromptSections.set(id, text)
            return { ok: true }
          },
          // The plugin's view of the shared map: what will reach the next prompt.
          sections: () => Object.fromEntries(ctx.kernel.pluginPromptSections),
        },
        llm: () => ({
          model: ctx.cfg.llm.model,
          // `ctx.cfg.llm` carries the WIRE (how to talk), not a catalogue row id —
          // the provider name lives in the row that produced this config, and a
          // plugin that needs it can match on model + wire.
          wireFormat: ctx.cfg.llm.wireFormat,
        }),
        session: () => {
          // What the UI is looking at, since that is what a panel is about. A
          // plugin that needs another conversation asks the host for it by id.
          const state = ctx.activeState()
          return {
            ...(state ? { sessionId: state.id } : {}),
            ...(state?.manualTitle ? { title: state.manualTitle } : {}),
            messages: state?.history.length ?? 0,
          }
        },
      }
    },
    pluginTools(name) {
      // Built against the KERNEL's hub, so a tool a plugin registers is in the
      // catalogue the run advertises from. The hub satisfies `LocalToolSink`
      // structurally — this is the seam, so neither layer names the other.
      //
      // One server per plugin, id-prefixed so a plugin-declared server can never
      // collide with one the user declared by hand.
      return createToolHandle({
        plugin: name,
        serverId: `plugin:${name}`,
        sink: ctx.kernel.plugins,
      })
    },
    dropPluginStages(name) {
      ctx.kernel.moduleBridge.removeAllFor(name)
    },
    dropPluginServers(name) {
      return ctx.kernel.plugins.removeServersOf(name)
    },
    pruneOrphanPluginServers(knownPlugins) {
      return ctx.kernel.plugins.pruneOrphanServers(knownPlugins)
    },
    moduleApi<T>(id: string): T | undefined {
      // The registry is live: a module adopted after boot (the manager's set) is
      // reachable here without rebuilding anything.
      return ctx.kernel.modules.get<T>(id)
    },
    isModuleEnabled(id) {
      // `moduleApi` keeps resolving after a module is switched off (the
      // capability stays registered), so a caller that must refuse to ACT has to
      // ask this instead. The host's `/goal` guard did exactly that against a
      // method that was never implemented — the `?.` made it silently true.
      return ctx.kernel.modules.isEnabled(id)
    },
    registerBuiltinModules(into) {
      // The built-ins, described from what the feed actually holds — not from a
      // list in another file that could drift away from it.
      staticModuleFallback(into, {
        llm: ctx.kernel.modules.get('llm') ?? null,
        registry: ctx.kernel.registry,
        surface: ctx.kernel.surface,
        executor: ctx.kernel.executor,
        compaction: {
          compact: compactToTarget as never,
          extract: ((
            m: never[],
            cap: number,
            threshold?: number,
            opts?: { hardLimit?: boolean; modelSummary?: string },
          ) =>
            compressContextExtractively(m, {
              thresholdTokens: threshold ?? Math.floor(cap * 0.85),
              contextLimitTokens: cap,
              modelSummary: opts?.modelSummary,
              hardLimit: opts?.hardLimit,
            })) as never,
          count: tokenCount as never,
        },
        markdown: normalizeAssistantMarkdown,
        extern: ctx.kernel.plugins,
        hitl: null,
        shell: null,
        prompt: null,
        session: null,
      })
    },
    adoptModules(
      registry: ModuleRegistry,
      origin: { via: 'manager' | 'fallback'; reason: string; groups?: ModuleGroupSpec[] },
    ) {
      // Filled by REFERENCE, so the composition (which holds this same object)
      // sees the manager's set without being rebuilt — and rebuilding would
      // recreate the plugin hub and orphan every child process already started.
      try {
        ctx.kernel.modules.adopt(registry)
        // Remembered so `/modules` can say WHICH set is in force. Without it a
        // session on the fallback looks exactly like one on the manager, and the
        // user has no way to learn that the file they edited is not the file
        // that ran.
        ctx.bootOrigin = { via: origin.via, reason: origin.reason }
        // The groupings arrive WITH the set, because they are the manager's claim
        // about it — collecting them anywhere else would be a second opinion about
        // a fact that belongs to one place.
        ctx.moduleGroups = origin.groups ?? []
      } catch (err) {
        // Already has a set: a second bootstrap (a React double-invoke in dev)
        // must not be able to rearrange a running program's modules.
        const message = err instanceof Error ? err.message : String(err)
        ctx.emit({
          type: 'block',
          block: noticeMetaBlock(
            createNotice({
              kind: 'plugin',
              severity: 'warn',
              title: '模块集未替换',
              data: { error: message, source: 'plugin' },
            }),
            `模块集未替换：${message}`,
          ),
        })
      }
    },
    modulesView() {
      return {
        via: ctx.bootOrigin.via,
        reason: ctx.bootOrigin.reason,
        modules: ctx.kernel.modules.list(),
        // The groupings are the manager's claim about the set, so they arrive
        // with it rather than being hard-coded here — a grouping in source would
        // be a second, contradictable statement of the same fact.
        groups: ctx.moduleGroups,
      }
    },
    connectors() {
      return ctx.kernel.connectors as Connectors
    },
    setModuleEnabled(id, on) {
      const res = ctx.kernel.modules.setEnabled(id, on)
      // A refusal is a normal outcome, not an error: the required rule and the
      // dependency rule both live in the registry, and it is the only thing that
      // can answer. Passing the reason through keeps the wording in one place.
      if (id === 'compaction' && res.ok) {
        // The switch is process-wide, so every conversation's view of it changes.
        for (const state of ctx.states.values()) {
          if (!on) ctx.abortSummary(state)
          ctx.emitStats(state, {
            enabled: on,
            compressing: on ? ctx.summaryActive(state) : false,
            reason: on ? 'run' : 'disabled',
          })
        }
      }
      return res
    },
    async addPlugin(draft) {
      try {
        const hub = ctx.kernel.plugins
        hub.addServer({
          id: draft.id,
          name: draft.name,
          transport: draft.transport,
          ...(draft.command ? { command: draft.command } : {}),
          ...(draft.args ? { args: draft.args } : {}),
          ...(draft.url ? { url: draft.url } : {}),
          // A plugin that ships its own server wants it LIVE at boot, not parked
          // until something asks for its tools; without this the flag never
          // crosses the seam and `autoLoad` is inert again.
          ...(draft.autoLoad ? { autoLoad: true } : {}),
          // Declared from the TUI, so it belongs to the program's own store —
          // 'config' would claim the user wrote it into config.json and lock the
          // registry out of ever removing it again.
          origin: 'local',
          // When a PLUGIN declared it, the ownership travels with it: unloading
          // that plugin must take the server back, which is only possible if the
          // hub was told whose it was.
          ...(draft.declaredBy ? { declaredBy: draft.declaredBy } : {}),
        })
        // A declaration that asked for boot is starting right now. Waiting for it
        // is what lets the PLUGIN tell its user whether its server came up — a
        // panel that says `idle` while the process is dying is a lie.
        await hub.startAutoLoad()
        const state = hub.status().find((s) => s.id === draft.id)
        if (state?.state === 'error') return { ok: false, reason: state.error ?? 'failed to start' }
        return { ok: true }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : String(err) }
      }
    },
    pluginMarketSearch(req) {
      return searchSkillMarket(req)
    },
    pluginResolveSkill(req) {
      return req.source === 'github'
        ? resolveGithubSkill({
            ref: req.ref,
            ...(req.version ? { version: req.version } : {}),
            ...(req.subdir ? { subdir: req.subdir } : {}),
          })
        : resolveClawhubSkill({
            ref: req.ref,
            ...(req.version ? { version: req.version } : {}),
          })
    },
    async pluginInstallSkill(req) {
      const hub = ctx.kernel.plugins
      const installed = await installSkill({ hub, skillsDir: ctx.cfg.skillsDir }, req)
      // Declaring the book IS the installation: a file server has nothing to
      // start, and `addServer` persists it for the next boot.
      hub.addServer(installed.server)
      ctx.emit({ type: 'plugins_updated', ts: Date.now(), reason: 'install' }, ctx.activeId)
      return installed.result
    },
    async managePlugin(op, id) {
      const hub = ctx.kernel.plugins
      const server = hub.listServers().find((s) => s.id === id)
      if (!hub.status().some((s) => s.id === id))
        return { ok: false, reason: `unknown plugin: ${id}` }
      /**
       * Tell connected surfaces the plugin roster moved.
       *
       * The change is pushed as an EVENT (web's `plugins_updated`) instead of
       * making every client poll the registry: a plugin switched off in one
       * window must disappear from the others without a reload.
       */
      const announce = (): void => {
        ctx.emit({ type: 'plugins_updated', ts: Date.now(), reason: op }, ctx.activeId)
      }
      try {
        if (op === 'toggle') {
          // The direction is resolved HERE, next to the state it reads: the
          // reducer records the intent to toggle, not the value it should become,
          // so two keys pressed on one row can never both mean "off".
          hub.setEnabled(id, !hub.status().find((s) => s.id === id)!.enabled)
          announce()
          return { ok: true }
        }
        if (op === 'remove') {
          const removed = hub.removeServer(id)
          if (!removed.ok) return removed
          // A book's declaration and its directory are one installation: leaving
          // the files behind would let a later reinstall collide with an orphan.
          if (server?.transport === 'file') {
            try {
              removeSkillDir(id, ctx.cfg.skillsDir)
            } catch (err) {
              announce()
              return { ok: false, reason: err instanceof Error ? err.message : String(err) }
            }
          }
          announce()
          return removed
        }
        const reloaded = await hub.reload(id)
        if (reloaded.ok) announce()
        return reloaded
      } catch (err) {
        // `reload` throws for an unknown id and the transport can throw on a
        // refused spawn. Either way the user asked for something and it did not
        // happen, so it comes back as a refusal rather than as a crash.
        return { ok: false, reason: err instanceof Error ? err.message : String(err) }
      }
    },
  }
}
