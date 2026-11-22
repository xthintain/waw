import { openPanel } from './config/panel-state.js'
import type { PluginUICtx } from './plugin/model.js'
import type { ThinkCtx } from './stream/Stream.js'
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import { appReducer, initialState, lastThinkingIndex } from './ui-state/reducer.js'
import type { AppAction } from './ui-state/reducer.js'
import type { StreamBlock } from './ui-state/model.js'
import { THINK_EXPAND_LINES, THINK_STREAM_LINES } from './ui-state/model.js'
import { kernelFeed } from './feed/feed.js'
import type { Feed } from './feed/feed.js'
import { resolveShellTarget } from './agent/shell-target.js'
import { chunkToKeyEvents, keyToActions } from './input/keys.js'
import { filterTools } from './input/toolIndex.js'
import { parseSlash } from './slash/index.js'
import { loadLayout, saveLayout } from './store/layout-store.js'
import { captureSessionConfig } from './config/session-config.js'
import { useTerminalSize } from './lib/terminal-size.js'
import { theme, type ThemeMode } from './theme.js'
import { TopBar } from './shell/TopBar.js'
import { planTopbar } from './shell/topbar-layout.js'
import { PALETTE_ROWS, styledPinnedRows } from './layout/frame-budget.js'
import { planPanes } from './layout/plan-panes.js'
import { StatusBar } from './shell/StatusBar.js'
import { Stream, fitStream, metaLine, railBaseAt } from './stream/Stream.js'
import { EmptyState } from './stream/EmptyState.js'
import { clipText } from './lib/clip-text.js'
import { TextInput } from './input/TextInput.js'
import { Palette } from './input/palette.js'
import { HitlPrompt } from './feed/HitlPrompt.js'
import { Panes } from './panes/panes.js'
import { createPluginHost } from './plugin/host.js'
import { mapAgentEvent } from './feed/mapper.js'
import { CONFIG_UI, MODEL_UI } from './plugin/model.js'
import { openModelPanel } from './config/model-panel.js'
import { activeProvider } from './config/provider-choices.js'
import { readProviders } from './config/provider-choices.js'
import { STREAM_LEADING } from './stream/leading.js'
import { compactNote } from './agent/context.js'
import { defaultQuit, readLlmFileBlockSafe, saveConfigPatch } from './app/shell-actions.js'
import { usePluginBoot } from './app/use-plugin-boot.js'
import { buildOverlayNode } from './app/AppOverlay.js'
import { resolveWorkspaceRoot } from './config/index.js'
import { canonicalRoot, scopeOf } from './local/session-scope.js'
import { bandGeometry, blockAtClick } from './input/click-target.js'

/**
 * The TUI root — the wiring hub. Owns the reducer (dispatch!), the feed
 * subscription, the global keyboard router, and the render composition. The
 * agent's token/tool content comes from the feed (backend's job); everything
 * here is frontend interactivity. The plugin host is created against the same
 * dispatch, so a plugin's mount/status/open become regular reducer actions.
 */
export function App({ feed: feedProp, onQuit }: { feed?: Feed; onQuit?: () => void }) {
  // The feed is built FIRST so the reducer can be seeded from it synchronously:
  // the header must show the configured model / reasoning / ctx from the very
  // first frame, and a UI default must never be pushed back as if the user chose
  // it (see the reasoning-sync effect below).
  const feed = useMemo(() => feedProp ?? kernelFeed(), [feedProp])
  const [state, dispatch] = useReducer(appReducer, undefined, () => {
    const base = initialState()
    const seeded = feed.metrics?.()
    return seeded ? { ...base, metrics: { ...base.metrics, ...seeded } } : base
  })
  /** Which resume/new intent is current (see the `/resume` effect). */
  const resumeSeq = useRef(0)
  const stateRef = useRef(state)
  stateRef.current = state

  // ── Click targeting ──
  // The input handler runs on Ink's own listener, outside the render that just
  // produced the frame, so the numbers a click resolves against are read through
  // refs: the band's geometry, the per-row block owners `fitStream` produced, and
  // where that window starts in the transcript. Kept in refs rather than closed
  // over so a click always meets the CURRENT frame, not the one when it was bound.
  const headerRowsRef = useRef(0)
  const bandRef = useRef({ railCols: 0, leftPaneCols: 0, centerColumns: 80, rows: 0 })
  const rowOwnersRef = useRef<readonly number[]>([])
  const firstIndexRef = useRef(0)

  // Agent-turn frame ticker: drives the rolling gradient on the `agent` label
  // (and the live `working` bottom marker) while a turn is running. Killed the
  // moment the turn closes, so an idle/done frame costs zero CPU.
  const running = state.agentState === 'run'
  const [phase, setPhase] = useState(0)
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setPhase((p) => p + 1), 90)
    return () => clearInterval(id)
  }, [running])

  // ── Thinking window: one-shot collapse/expand transitions ──
  // The shimmer and breathing ride the `phase` ticker (free while running); the
  // two transitions each need a few frames of their own, so they get a single
  // short timer that exists only while a transition is in flight.
  const lastThink = lastThinkingIndex(state.blocks)
  const lastThinkBlock = lastThink >= 0 ? state.blocks[lastThink] : undefined
  const settledMs = lastThinkBlock?.kind === 'thinking' ? lastThinkBlock.ms : undefined
  const [anim, setAnim] = useState<{
    index: number
    kind: 'collapse' | 'expand'
    t: number
  } | null>(null)
  const prevStamp = useRef<{ index: number; ms: number | undefined }>({ index: -1, ms: undefined })
  const prevFocus = useRef<{ index: number; focus: boolean }>({ index: -1, focus: false })

  // A segment settling (its span lands on the block) plays the collapse.
  useEffect(() => {
    const prev = prevStamp.current
    if (
      lastThink >= 0 &&
      settledMs !== undefined &&
      prev.index === lastThink &&
      prev.ms === undefined
    )
      setAnim({ index: lastThink, kind: 'collapse', t: 0 })
    prevStamp.current = { index: lastThink, ms: settledMs }
  }, [lastThink, settledMs])

  // ctrl+e opening a segment plays the reveal.
  useEffect(() => {
    const idx = state.thinkView?.index ?? -1
    const focus = state.thinkView?.focus === true
    const prev = prevFocus.current
    if (focus && (!prev.focus || prev.index !== idx)) setAnim({ index: idx, kind: 'expand', t: 0 })
    prevFocus.current = { index: idx, focus }
  }, [state.thinkView?.index, state.thinkView?.focus])

  useEffect(() => {
    if (!anim) return
    const dur = anim.kind === 'collapse' ? 400 : 320
    const t0 = Date.now()
    const id = setInterval(() => {
      const t = Math.min(1, (Date.now() - t0) / dur)
      if (t >= 1) setAnim(null)
      else setAnim((a) => (a ? { ...a, t } : a))
    }, 80)
    return () => clearInterval(id)
  }, [anim?.index, anim?.kind])

  // The animated body-line count handed to the renderer AND the row budget, so
  // the frame never reserves rows the picture isn't drawing.
  const thinkAnim = useMemo(() => {
    if (!anim) return null
    const b = state.blocks[anim.index]
    if (!b || b.kind !== 'thinking') return null
    const cap =
      state.thinkView?.focus && state.thinkView.index === anim.index
        ? THINK_EXPAND_LINES
        : THINK_STREAM_LINES
    const lines = Math.ceil(cap * (anim.kind === 'collapse' ? 1 - anim.t : anim.t))
    return { index: anim.index, lines: Math.max(0, lines), kind: anim.kind }
  }, [anim, state.blocks, state.thinkView])

  const thinkCtx: ThinkCtx = {
    running,
    focusIndex: state.thinkView?.focus ? state.thinkView.index : null,
    offset: state.thinkView?.offset ?? 0,
    follow: state.thinkView?.follow ?? running,
    streamCap: THINK_STREAM_LINES,
    expandCap: THINK_EXPAND_LINES,
    anim: thinkAnim,
  }

  // Feed: the stream's event source. Submit drives it; a real kernel may emit
  // plugin-mount / metrics events as it runs. `feedProp` is a test seam — a feed
  // whose subscribe emits a hitl event up front. It is built above (before the
  // reducer) so the header can be seeded from config.

  // Layout persistence: hydrate once, then save on reorder/dock changes. The
  // hydrate effect MUST run before the feed subscription effect — it sets the
  // stored dock first so a plugin panel UI (mounted by boot `pluginMount`) appends
  // on top rather than being clobbered by the stored pane list.
  useEffect(() => {
    const loaded = loadLayout()
    if (loaded)
      dispatch({ type: 'hydrateLayout', chipOrder: loaded.chipOrder, panes: loaded.panes })
  }, [])
  useEffect(() => {
    saveLayout({ chipOrder: state.chipOrder, panes: state.layout.panes })
  }, [state.chipOrder, state.layout.panes])

  // Plugin host: a stable seam against the reducer. Mounting is driven by the
  // kernel — `subscribe` emits `pluginMount` events, which `mapAgentEvent` routes
  // to `host.mount`.
  const host = useMemo(() => createPluginHost(dispatch), [dispatch])
  useEffect(() => feed.subscribe((e) => mapAgentEvent(e, dispatch, host)), [feed, host])

  usePluginBoot({ feed, host, dispatch, state })

  // Reasoning effort: the reducer owns the displayed level (chip + header), and
  // every change is pushed to the kernel so the NEXT request uses it (the feed
  // persists it and reports whether it survives a restart). The first
  // observation is the boot seed coming FROM the feed, so it is never pushed
  // back — that would let a UI default overwrite the configured level.
  const syncedReasoning = useRef<string | null>(null)
  useEffect(() => {
    const effort = state.metrics.reasoning
    if (syncedReasoning.current === null || syncedReasoning.current === effort) {
      syncedReasoning.current = effort
      return
    }
    syncedReasoning.current = effort
    feed.setReasoning?.(effort)
  }, [feed, state.metrics.reasoning])

  // Bind the SESSION configuration. The App owns it (model, effort, chip order,
  // panes) and the feed owns the session file, so the App hands over a provider
  // that the feed calls at save time. Reading through `stateRef` keeps the
  // registration stable (no re-register per keystroke) while still capturing the
  // configuration actually in force.
  useEffect(() => {
    feed.setSessionConfig?.(() =>
      captureSessionConfig({
        model: stateRef.current.metrics.model,
        reasoningEffort: stateRef.current.metrics.reasoning,
        contextTokens: stateRef.current.metrics.ctxCap,
        chipOrder: stateRef.current.chipOrder,
        panes: stateRef.current.layout.panes,
      }),
    )
  }, [feed])

  // The /tools inventory: read straight from the feed, so the pane describes the
  // session rather than a fixture. The memo is keyed on the plugin list because a
  // server changing state republishes THAT, and the inventory includes it — and
  // on the module order, because a module switch also changes which built-ins are
  // offered. Omitting the second key was a real bug: `/modules` said `shell off`
  // while this pane went on listing `shell::exec`, 7 of 7, until a restart.
  const toolInventory = useMemo(
    () => feed.toolInventory?.() ?? [],
    [feed, state.pluginServers, state.moduleOrder],
  )
  // The key router must clamp the /tools cursor against the FILTERED list, and it
  // cannot call the feed. Mirror that count into the state, the same way the
  // module order is mirrored.
  useEffect(() => {
    dispatch({
      type: 'setToolCount',
      count: filterTools(toolInventory, state.toolsQuery).length,
    })
  }, [toolInventory, state.toolsQuery])

  const closePlugin = (uiId: string) => dispatch({ type: 'pluginClose', uiId })

  // Quit: the ONE place the process actually leaves. ctrl+c, `/quit` and the
  // File ▸ Quit item all reduce to `state.quitRequested`; the reducer only
  // records the intent (it must stay pure), and this effect owns the teardown:
  // cancel the running kernel so tools / the LLM stream are aborted, then leave.
  // `onQuit` is the test seam — the harness passes a spy instead of exiting.
  const quit = onQuit ?? defaultQuit
  useEffect(() => {
    if (!state.quitRequested) return
    feed.cancel()
    // Reap the plugin child processes BEFORE leaving. `dispose` may be async (the
    // MCP SDK ends a server's stdin and then signals it), and `process.exit`
    // would cut that short — orphaning every stdio plugin the session loaded,
    // still holding its pipes. A feed without `dispose` (a test double, an older
    // caller) quits immediately, as before.
    const done = feed.dispose?.()
    if (done && typeof (done as Promise<void>).then === 'function') {
      let left = false
      const leave = () => {
        if (left) return
        left = true
        quit()
      }
      // Bounded: a wedged server must not trap the user in a CLI they asked to
      // quit. The same 2s the SDK allows itself per signal, plus a margin.
      const timer = setTimeout(leave, 5000)
      void Promise.resolve(done).then(
        () => {
          clearTimeout(timer)
          leave()
        },
        () => {
          clearTimeout(timer)
          leave()
        },
      )
    } else {
      quit()
    }
  }, [state.quitRequested, feed, quit])

  // Boot starts a NEW conversation — deliberately no auto-restore. Opening a
  // saved transcript is a deliberate act (`/resume`), never a boot side effect:
  // otherwise the CLI greets you with yesterday's turn, and a stale conversation
  // reads as the current one. `feed.sessions`/`feed.session` exist only for the
  // `/resume` effect below.

  // `/resume` — the reducer records only the request (it must stay pure); the
  // I/O lives here. A bare `/resume` opens the picker (the reducer has already
  // put it on screen in its loading state); `/resume <id>` opens that one.
  //
  // The list is read WHOLE and every row is classified against the directory
  // this process was started in. The picker hides the `other` rows by default
  // but keeps them for the `a` toggle — so isolation is a presentation rule the
  // user can lift, not a filter that destroys the answer.
  useEffect(() => {
    const req = state.resumeRequested
    if (!req) return
    // Every request gets a number; only the newest one may dispatch its result.
    // Without it a slow file read from an abandoned `/resume` would restore over
    // whatever the user asked for afterwards (`/new`, or another id).
    const seq = ++resumeSeq.current
    // Clear first: the request must fire exactly once, not on every re-render.
    dispatch({ type: 'resumeHandled' })
    void (async () => {
      // Ask the FEED what is running, not the view: `agentState` is rewritten
      // by `/help` or `/tools` typed mid-turn, and feed events carry no session
      // id, so adopting a transcript under a live run would let that run's
      // tokens land in it.
      const live = feed.liveRuns ? await feed.liveRuns().catch(() => []) : []
      if (seq !== resumeSeq.current) return
      if (live.length > 0) {
        dispatch({ type: 'sessionsClose' })
        dispatch({
          type: 'append',
          block: {
            kind: 'meta',
            text: 'resume is unavailable while a turn is running — wait for it to finish',
          },
        })
        return
      }
      if (typeof req === 'string') {
        const saved = await feed.session?.(req)
        // Superseded while the file was being read: the newer intent owns the
        // screen, and the feed has already refused to adopt this one.
        if (seq !== resumeSeq.current) return
        if (saved) {
          dispatch({ type: 'restore', blocks: saved.blocks, title: saved.title })
          return
        }
        dispatch({
          type: 'append',
          block: { kind: 'meta', text: `no session "${req}" — /resume lists them` },
        })
        return
      }
      // A failed read still has to ANSWER: the picker is on screen in its
      // loading state, and leaving it there forever reads as a hung app.
      const list = (await feed.sessions?.().catch(() => [])) ?? []
      if (seq !== resumeSeq.current) return
      const root = canonicalRoot(resolveWorkspaceRoot())
      dispatch({
        type: 'sessionsLoaded',
        rows: list.map((s) => ({
          id: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
          workspaceRoot: s.workspaceRoot,
          scope: scopeOf(s.workspaceRoot, root),
        })),
      })
    })()
  }, [state.resumeRequested, feed])

  // /new: the reducer resets the transcript; forgetting the CONVERSATION is the
  // feed's job, because the feed owns the message array the model sees.
  useEffect(() => {
    if (!state.newSessionRequested) return
    // A pending `/resume` read must not undo this: bump the token so its result
    // is ignored when it lands (the feed bumps its own adopt sequence too).
    resumeSeq.current += 1
    feed.newSession?.()
    dispatch({ type: 'newSessionHandled' })
  }, [feed, state.newSessionRequested])

  // /model: the picker opens from the ACTIVE PROVIDER (a model belongs to one provider),
  // read from the file — and the provider's /models endpoint is asked in the BACKGROUND,
  // so the command draws immediately instead of waiting on a round trip.
  useEffect(() => {
    if (state.overlay !== MODEL_UI || state.model) return
    const provider = activeProvider(readProviders(readLlmFileBlockSafe()))
    if (!provider) {
      dispatch({
        type: 'append',
        block: { kind: 'meta', err: true, text: '没有可用的 provider —— 先用 /config 添加一个' },
      })
      dispatch({ type: 'configDone', close: true })
      return
    }
    dispatch({ type: 'modelOpen', panel: openModelPanel(provider) })
    void (async () => {
      const res = (await feed.providerModels?.()) ?? {
        ok: false,
        models: [],
        reason: 'no endpoint',
      }
      dispatch({ type: 'modelFetched', result: res })
    })()
  }, [feed, state.overlay, state.model])

  // Perform the pick: a model belongs to the provider in force, so it is written into
  // that provider's entry — and, like a provider switch, it lands on the NEXT run.
  useEffect(() => {
    const effect = state.modelEffect
    if (!effect) return
    if (effect.kind === 'close') {
      dispatch({ type: 'modelDone' })
      dispatch({ type: 'configDone', close: true })
      return
    }
    const panel = state.model
    if (panel) {
      const file = readLlmFileBlockSafe()
      const list = readProviders(file)
      const providers = list.providers.map((p) =>
        p.id === panel.provider.id ? { ...p, model: effect.model } : p,
      )
      const res = saveConfigPatch({ llm: { active: list.active, providers } })
      dispatch({
        type: 'append',
        block: {
          kind: 'meta',
          err: !res.ok,
          text: res.ok
            ? `已把 ${panel.provider.id} 的模型设为 ${effect.model}（下一轮生效）`
            : `写入失败：${res.reason}`,
        },
      })
    }
    dispatch({ type: 'modelDone' })
  }, [feed, state.modelEffect, state.model])

  // /config: the reducer opened the overlay; the CATALOGUE and the session's own
  // settings are I/O and live-状态, so the App reads them and hands the panel in. One
  // frame of "no panel" is the cost of keeping the reducer pure.
  useEffect(() => {
    if (state.overlay !== CONFIG_UI || state.config) return
    const file = readLlmFileBlockSafe()
    // The SETTINGS come from the feed (it owns the runtime the kernel reads); only the
    // provider catalogue is read from the file. A panel built from literals shows
    // defaults the session may not be using.
    const live = feed.panelSettings?.()
    dispatch({
      type: 'configOpen',
      panel: openPanel(file, {
        // Same per-platform fallback the feed uses (`panelSettings`): the literal
        // 'pwsh' that used to sit here told a Linux session it was running pwsh.
        shell: live?.shell ?? resolveShellTarget().name,
        shellFromEnv: !!process.env.WAW_SHELL_EXECUTABLE?.trim(),
        apiKeyFromEnv: !!process.env.WAW_LLM_API_KEY?.trim(),
        leading: live?.leading ?? String(STREAM_LEADING),
        theme: live?.theme ?? 'auto',
        autoCompact: live?.autoCompact ?? 'on',
        threshold: live?.threshold ?? '85%',
      }),
    })
  }, [feed, state.overlay, state.config])

  // Perform the panel's pending effect. Switching a provider or changing a setting is
  // the feed's business (it owns the kernel), writing the file is the config module's —
  // and the panel is told what happened so it can say so.
  useEffect(() => {
    const effect = state.configEffect
    if (!effect) return
    if (effect.kind === 'close') {
      dispatch({ type: 'configDone', close: true })
      return
    }
    if (effect.kind === 'setting') {
      const value = effect.id === 'leading' ? (Number(effect.value) as 1 | 1.5 | 2) : effect.value
      const patch =
        effect.id === 'shell'
          ? { shell: effect.value }
          : effect.id === 'leading'
            ? { leading: value as 1 | 1.5 | 2 }
            : effect.id === 'theme'
              ? { themeMode: effect.value as ThemeMode | 'auto' }
              : effect.id === 'autoCompact'
                ? { autoCompact: effect.value === 'on' }
                : effect.id === 'threshold'
                  ? { compactThreshold: Number(effect.value.replace('%', '')) / 100 }
                  : {}
      if (Object.keys(patch).length > 0) feed.reconfigure?.(patch)
      dispatch({ type: 'configDone' })
      return
    }
    if (effect.kind === 'apply') {
      const res = feed.reconfigure?.({ provider: effect.active })
      dispatch({
        type: 'append',
        block: {
          kind: 'meta',
          err: !!res?.saveError,
          text: res?.saveError
            ? `provider 切换失败：${res.saveError}`
            : `已切换 provider 为 ${effect.active}（下一轮生效）`,
        },
      })
      dispatch({ type: 'configDone' })
      return
    }
    if (effect.kind === 'save') {
      // The draft, written as the catalogue the file holds — merged, so a key this code
      // does not know about survives.
      const draft = state.config?.draft
      const res = draft
        ? saveConfigPatch({ llm: { active: draft.active, providers: draft.providers } })
        : { ok: false as const, reason: 'no panel' }
      dispatch({
        type: 'append',
        block: {
          kind: 'meta',
          err: !res.ok,
          text: res.ok
            ? '已写入 config.json · provider 下一轮生效，设置立即生效'
            : `写入失败：${res.reason}`,
        },
      })
      dispatch({ type: 'configDone' })
    }
  }, [feed, state.configEffect, state.config])

  // /compact: compact now, and report it either way. Compaction deletes information,
  // so silence would be the one thing worse than the deletion itself.
  useEffect(() => {
    if (!state.compactRequested) return
    dispatch({ type: 'compactHandled' })
    void (async () => {
      const outcome = await feed.compactOutcome?.()
      const report = outcome?.report ?? feed.compact?.()
      dispatch({
        type: 'append',
        block: {
          kind: 'meta',
          metaKind: 'compaction',
          text:
            outcome?.note ??
            (report
              ? compactNote(report, stateRef.current.metrics.ctxCap)
              : '无需压缩：上下文未超过阈值，或已无可压缩的工具结果'),
        },
      })
    })()
  }, [feed, state.compactRequested])

  useInput((input, key) => {
    // The /config panel owns the keyboard while it is open: its keys must not fall
    // through into the prompt (a panel "x" is a command, not a letter).
    if (state.overlay === CONFIG_UI || state.overlay === MODEL_UI) {
      const type = state.overlay === CONFIG_UI ? 'configKey' : 'modelKey'
      for (const ev of chunkToKeyEvents(input, key)) {
        const special = ev.upArrow || ev.downArrow || ev.return || ev.escape || ev.backspace
        // A chunk can carry SEVERAL letters (`pt` from a fast type, a paste).
        // The panels take one character per key, so the chunk is split here —
        // otherwise everything after the first letter was silently dropped.
        const parts = !special && ev.input.length > 1 ? [...ev.input] : [ev.input]
        for (const part of parts) {
          // The two overlays speak the same key shape, so the MESSAGE differs and
          // nothing else does — which is why they can be learned from each other.
          dispatch({
            type,
            key: {
              // Both panels delete on a backspace they can SEE: it carries no
              // `input`, and dropping the flag made the key do nothing at all.
              input: ev.backspace ? '\b' : part,
              upArrow: ev.upArrow,
              downArrow: ev.downArrow,
              return: ev.return,
              escape: ev.escape,
            },
          })
        }
      }
      return
    }
    // `shadow` mirrors the reducer as this callback's actions are dispatched.
    // One read can carry SEVERAL keys (see `chunkToKeyEvents`: a coalesced
    // `"hello\r"` is text-then-Enter), and React batches the dispatches — so
    // `stateRef.current` still holds the state from before this callback while
    // the second key is routed. A submit that read it would carry an empty
    // prompt, `feed.run` would never be called, and the optimistic
    // `agentState: 'run'` the reducer sets would sit on screen forever with no
    // turn behind it. Advancing a local copy through the same reducer makes each
    // key in the chunk see the ones before it, exactly as the reducer does.
    let shadow = stateRef.current
    const step = (a: AppAction): void => {
      dispatch(a)
      shadow = appReducer(shadow, a)
    }
    for (const ev of chunkToKeyEvents(input, key)) {
      // A click is resolved HERE, not in the key router: only the App knows where
      // the body band sits (header height, docked panes) and which rows it drew.
      // Everything else about the window has to be closed first — a fullscreen
      // surface means the transcript is not on screen to be pointed at.
      if (ev.click) {
        if (!shadow.overlay && !shadow.menu.open && !shadow.layoutMode) {
          const idx = blockAtClick(
            ev.click,
            bandGeometry({
              headerRows: headerRowsRef.current,
              ...bandRef.current,
            }),
            rowOwnersRef.current,
            firstIndexRef.current,
          )
          if (idx !== null) step({ type: 'blockClick', index: idx })
        }
        continue
      }
      for (const a of keyToActions(ev, shadow)) {
        if (a.type !== 'submit') {
          step(a)
          continue
        }
        const hitl = shadow.hitl
        if (hitl) {
          feed.respond(hitl.id, shadow.input.trim())
          step({ type: 'setInput', value: '' })
          continue
        }
        const prompt = shadow.input.trim()
        const running = shadow.agentState === 'run'
        step(a)
        // A message typed mid-turn is queued into the running kernel (drained
        // at its next turn); an idle submit starts a fresh run. A `/…` line is
        // handled entirely by the reducer (`submit` runs the command), so it
        // must not also reach the model as prose.
        if (prompt && !parseSlash(prompt)) {
          if (running) feed.queue(prompt)
          else feed.run(prompt)
        }
      }
    }
  })

  // Plugin render context: the reported lifecycle/PIDs live in reducer state,
  // and `close` asks the host to drop the UI back out of its slot.
  const ctxFor = (uiId: string): PluginUICtx => {
    const meta = state.plugins[uiId]
    return {
      lifecycle: meta?.lifecycle ?? 'active',
      pids: meta?.pids ?? [],
      close: () => closePlugin(uiId),
    }
  }

  const palette = state.palette
  // Size is taken PASSIVELY (lib/terminal-size): one read at mount, then
  // push-only updates on the terminal's `resize` event — no polling.
  const { columns, rows } = useTerminalSize()
  // ── Width budget for the center column ──
  // `columns` is the WHOLE terminal, which is right for the chrome (header,
  // status bar, input, palette — they span the frame) and WRONG for the center
  // column, which shares its row with any docked pane. Handing the center's
  // content the terminal width is what let the transcript's right-aligned rows
  // and the welcome card paint over a docked pane. `planPanes` divides the row
  // and is the single source for both halves.
  const plan = useMemo(() => planPanes(columns ?? 80, state.layout), [columns, state.layout])
  // ── Height budget for the stream ──
  // The header's height comes from the SAME plan TopBar draws from
  // (`shell/topbar-layout`): as the terminal narrows it drops clusters from the
  // right, and a row that has nothing left disappears — so the reserved rows
  // shrink with it instead of leaving dead space. The only other thing that adds
  // rows is an OPEN MENU, whose items drop into the line under the menu row.
  // The plan already includes an open submenu (and hides the status row while
  // the menu bar is focused), so this IS the header height.
  const topbarRows = planTopbar(columns, state).rows
  // The dropdown is the one piece of chrome that can yield rows. On a short
  // terminal the full 9-row dropdown plus the header, status bar, input and the
  // body's borders is taller than the screen, and the INPUT row fell off the
  // bottom. Cap it to what is actually left, and charge the budget the same cap.
  const paletteRows = palette
    ? Math.min(PALETTE_ROWS, Math.max(4, (rows ?? 24) - topbarRows - 6))
    : 0
  // Chrome = header + StatusBar + TextInput, plus the palette when open, plus an
  // open approval gate, plus the body frame's 2 border rows. The frame REPLACED
  // the old two 1-row gutters: its top/bottom rules ARE the air separating the
  // body from the chrome. The gate MUST be counted here — leaving it out pushed
  // the gate and the input row past the bottom of the frame, so the prompt's key
  // hints were never painted at all.
  const reserved = styledPinnedRows({
    headerRows: topbarRows,
    palette: palette !== null,
    paletteRows,
    hitl: state.hitl,
  })
  // The stream is bounded to that budget so a huge block never overflows into the
  // pinned input row. Bounding is by rendered row count — wrap-aware (a CJK/long
  // line folds into several visual rows) via `columns` — anchoring the newest
  // content at the bottom. `scroll` browses upward.
  const tail = rows ? Math.max(rows - reserved, 2) : Number.MAX_SAFE_INTEGER
  // Mirror the size into the reducer so  can report it (diagnostics) and
  // the page step for PgUp/PgDn is one viewport — only the App knows how tall
  // the body band ended up.
  const viewRows = rows ? tail : 10
  useEffect(() => {
    dispatch({ type: 'setTermSize', columns, rows, viewRows })
  }, [columns, rows, viewRows])
  // While a turn is open (running, no close yet) the frame keeps a live `working`
  // bottom edge — synthetic, appended to the blocks so `fitStream` budgets for it.
  const lastKind = state.blocks[state.blocks.length - 1]?.kind
  const live: StreamBlock | null =
    running && lastKind !== 'close' ? { kind: 'close', label: 'working', live: true } : null
  const sourceBlocks = live ? [...state.blocks, live] : state.blocks
  const {
    blocks: visibleBlocks,
    air,
    clipTop,
    clipBottom,
    firstIndex,
    rowOwners,
    maxScroll,
  } = fitStream(sourceBlocks, tail, state.scroll, plan.centerColumns, thinkCtx)
  // The renderer is the only thing that knows how many rows the content occupies,
  // and the reducer is what OWNS the offset — so the measurement is handed over.
  // Without this the stored offset grows past the oldest row and a step back down is
  // spent undoing that instead of moving.
  useEffect(() => {
    dispatch({ type: 'setScrollLimit', max: maxScroll })
  }, [maxScroll])
  // Which block the band ends at. The keyboard toggles read this (`visibleLast`),
  // so `ctrl+o` hits the card on screen rather than the newest one in a
  // transcript that is three screens tall.
  const visibleLast = visibleBlocks.length ? firstIndex + visibleBlocks.length - 1 : -1
  useEffect(() => {
    dispatch({ type: 'setVisibleLast', index: visibleLast })
  }, [visibleLast])
  // Publish the frame's geometry for click targeting. `rowOwners` is already the
  // same measurement that produced the rows above, so a click cannot drift from
  // what was drawn.
  headerRowsRef.current = topbarRows
  rowOwnersRef.current = rowOwners
  firstIndexRef.current = firstIndex
  {
    const side = state.layout.panes.filter((p) => p.edge === 'left' || p.edge === 'right')
    const hasPanes = side.length > 0 || state.layout.panes.some((p) => p.edge === 'bottom')
    const planned = state.layout.panes.filter(
      (p) => p.edge === 'left' && plan.paneColumns[p.id] !== undefined,
    )
    // Same sum `Panes` lays out: the activity bar and its gap (only when anything
    // is docked), then each left pane plus its 1-column gap.
    bandRef.current = {
      railCols: hasPanes ? 2 : 0,
      leftPaneCols: planned.reduce((a, p) => a + (plan.paneColumns[p.id] ?? 0) + 1, 0),
      centerColumns: plan.centerColumns,
      rows: tail,
    }
  }

  // A status line (`reasoning → low`, a refused command) is not a conversation.
  // Before this split, appending one meta block REPLACED the welcome card with a
  // blank band holding that single row: switching reasoning effort looked like it
  // had wiped the screen. Keep the lines, keep the card under them.
  const metaBlocks = state.blocks.filter(
    (b): b is Extract<StreamBlock, { kind: 'meta' }> => b.kind === 'meta',
  )
  const metaOnly = metaBlocks.length === state.blocks.length
  const metaLines = metaOnly ? metaBlocks.flatMap((b) => metaLine(b).split('\n')) : []
  const center = metaOnly ? (
    <Box flexDirection="column">
      {metaLines.map((line, i) => (
        <Text key={i} color={theme.dim}>
          {clipText(` ${line}`, plan.centerColumns)}
        </Text>
      ))}
      <EmptyState
        columns={plan.centerColumns}
        rows={rows ? Math.max(1, tail - metaLines.length) : undefined}
      />
    </Box>
  ) : (
    <Stream
      blocks={visibleBlocks}
      air={air}
      clipTop={clipTop}
      clipBottom={clipBottom}
      firstIndex={firstIndex}
      railBase={railBaseAt(sourceBlocks, firstIndex)}
      running={running}
      phase={phase}
      think={thinkCtx}
      columns={plan.centerColumns}
    />
  )

  // The `/tools` inventory, built HERE rather than with the other overlays above:
  // its rows are clipped to the terminal width, and the whole terminal is what an
  // overlay gets — it replaces the frame, so unlike the center it is not a slice
  // of it. (It is not in the chain above because it needs that width, which is
  // only known past this point.)
  const overlayNode = buildOverlayNode({
    state,
    feed,
    ctxFor,
    toolInventory,
    columns,
    termRows: rows,
  })
  if (overlayNode) return overlayNode

  return (
    <Box flexDirection="column" height={rows}>
      <Box flexShrink={0}>
        <TopBar state={state} closePlugin={closePlugin} columns={columns} />
      </Box>
      {/* The body frame's border rows are the structural air (they replaced the
          old gutter rows). Under height pressure Yoga compresses flexible
          children — fractional heights make Ink paint every OTHER row — which
          is how the bottom gap once vanished while the top one survived. The
          band gets an EXPLICIT height and `flexShrink={0}` so the frame, and
          the pinned chrome below it, survive any pressure. */}
      <Box
        flexShrink={0}
        height={rows ? tail + 2 : undefined}
        flexDirection="column"
        borderStyle="round"
        borderColor={theme.line2}
        // The band's height is a budget, not a suggestion: a child that asks for
        // more rows (a fixed-height card, a list that grew) must be cut here
        // instead of painting over the frame's border and the status bar.
        overflow="hidden"
      >
        <Panes
          layout={state.layout}
          center={center}
          plugins={state.plugins}
          tools={toolInventory}
          closePlugin={closePlugin}
          widths={plan.paneColumns}
        />
      </Box>
      <Box flexShrink={0}>
        <StatusBar
          agentState={state.agentState}
          layoutMode={state.layoutMode}
          grabbing={state.layoutGrabbing}
          palette={palette ? palette.kind : null}
          thinkFocus={state.thinkView?.focus === true}
          hasThinking={lastThink >= 0}
          columns={columns}
          scrollRows={state.scroll}
        />
      </Box>
      {palette ? (
        <Box flexShrink={0}>
          <Palette
            kind={palette.kind}
            input={state.input}
            cursor={palette.cursor}
            columns={columns}
            maxRows={paletteRows}
          />
        </Box>
      ) : null}
      {state.hitl ? (
        <Box flexShrink={0}>
          <HitlPrompt hitl={state.hitl} />
        </Box>
      ) : null}
      {/* The input is the LAST rendered line so the terminal cursor (and thus the
          Windows IME anchor, when typing) sits at the prompt rather than at the
          frame's bottom-right corner. */}
      <Box flexShrink={0}>
        <TextInput
          value={state.input}
          cursor={state.cursor}
          palette={palette ? (palette.kind === '/' ? '/ commands' : '@ files') : null}
          columns={columns}
        />
      </Box>
    </Box>
  )
}
