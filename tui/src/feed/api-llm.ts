import { resolveShellTarget } from '../agent/shell-target.js'

import { resolveLlm } from '../agent/llm.js'

import { saveConfig } from '../config/index.js'

import {
  readProviders,
  activeProvider,
  resolvePersistTarget,
  writeProviders,
} from '../config/provider-choices.js'

import { parseReasoningDialect, probeRemoteModels } from '@waw/llm-compat'

import { readLlmFileBlock } from '../config/index.js'

import { setLeading, STREAM_LEADING } from '../stream/leading.js'

import { applyTheme, setThemeMode } from '../theme.js'

import { isOutputStyle } from '../config/output-style.js'

import type { Feed } from './types.js'

import type { FeedCtx } from './api-context.js'

export function llmApi(
  ctx: FeedCtx,
): Pick<
  Feed,
  | 'applyLlm'
  | 'llmSnapshot'
  | 'setSessionConfig'
  | 'reconfigure'
  | 'panelSettings'
  | 'providerModels'
> {
  return {
    applyLlm(patch) {
      const notes: string[] = []
      // A summary is built against the provider/model/recent split in force when
      // it started. Any of these changing makes its result the wrong answer.
      if (
        patch.provider ||
        patch.model ||
        patch.baseUrl ||
        patch.apiKey !== undefined ||
        patch.wireFormat ||
        patch.contextTokens !== undefined ||
        patch.compactThreshold !== undefined
      ) {
        for (const state of ctx.states.values()) ctx.abortSummary(state)
      }
      const touchesCatalogue =
        Boolean(patch.provider) ||
        Boolean(patch.model) ||
        Boolean(patch.baseUrl) ||
        patch.apiKey !== undefined ||
        Boolean(patch.wireFormat) ||
        Boolean(patch.persist)
      let resolved: Extract<ReturnType<typeof resolvePersistTarget>, { ok: true }> | null = null
      if (touchesCatalogue) {
        const list = readProviders(readLlmFileBlock(ctx.cfg.configDir))
        const next = resolvePersistTarget(list, patch)
        if (!next.ok) return next
        resolved = next
        const target = next.target
        ctx.cfg.llm.model = target.model ?? ctx.cfg.llm.model
        if (target.baseUrl) ctx.cfg.llm.baseUrl = target.baseUrl
        ctx.cfg.llm.wireFormat = target.wireFormat
        // Key comes from the row we landed on. A switch must not keep the previous
        // row's key; an omitted apiKey on the same row leaves that row's key.
        if (patch.apiKey !== undefined) ctx.cfg.llm.apiKey = patch.apiKey
        else if (next.switched) ctx.cfg.llm.apiKey = target.apiKey
        else if (target.apiKey) ctx.cfg.llm.apiKey = target.apiKey
        if (patch.model) notes.push(`model (${patch.model})`)
        if (next.switched || patch.provider) notes.push('provider (' + target.id + ')')
        if (patch.baseUrl) notes.push('baseUrl')
        if (patch.apiKey !== undefined) notes.push('apiKey')
        if (patch.wireFormat) notes.push('wireFormat')
      }
      if (patch.contextTokens !== undefined) {
        ctx.cfg.llm.contextTokens = patch.contextTokens
        ctx.runtime.contextTokens = patch.contextTokens
        notes.push('contextTokens')
      }
      if (patch.compactThreshold !== undefined) {
        const next = Math.min(0.85, Math.max(0.1, patch.compactThreshold))
        ctx.cfg.llm.compactThreshold = next
        ctx.runtime.compactThreshold = next
        notes.push(`compact@${Math.round(next * 100)}%`)
      }
      if (patch.reasoningDialect !== undefined) {
        ctx.cfg.llm.reasoningDialect = parseReasoningDialect(patch.reasoningDialect)
        notes.push(`dialect (${ctx.cfg.llm.reasoningDialect})`)
      }
      ctx.runtime.llm = resolveLlm(ctx.cfg, () => ctx.effort)
      if (patch.persist) {
        if (!resolved) return { ok: false, reason: 'no provider' }
        const target = resolved.target
        const llmPatch: Record<string, unknown> = {
          ...writeProviders(resolved.list),
          model: ctx.cfg.llm.model,
          ...(target.baseUrl ? { baseUrl: target.baseUrl } : {}),
          wireFormat: target.wireFormat,
          contextTokens: ctx.cfg.llm.contextTokens,
          autoCompact: ctx.cfg.llm.autoCompact,
          compactThreshold: ctx.cfg.llm.compactThreshold,
          ...(ctx.cfg.llm.reasoningDialect
            ? { reasoningDialect: ctx.cfg.llm.reasoningDialect }
            : {}),
        }
        if (patch.apiKey !== undefined) llmPatch.apiKey = patch.apiKey
        else if (target.apiKey) llmPatch.apiKey = target.apiKey
        else if (resolved.switched) llmPatch.apiKey = ''
        const saved = saveConfig(ctx.cfg.configDir, { llm: llmPatch })
        if (!saved.ok) return { ok: false, reason: saved.reason }
      }
      ctx.emit({
        type: 'metrics',
        metrics: { model: ctx.cfg.llm.model, ctxCap: ctx.cfg.llm.contextTokens },
      })
      ctx.emitStats(ctx.activeState() ?? ctx.EMPTY_STATE, { reason: 'run' })
      if (notes.length) {
        ctx.emit({
          type: 'block',
          block: { kind: 'meta', err: false, text: `llm → ${notes.join(', ')}（下一轮生效）` },
        })
      }
      return { ok: true }
    },
    llmSnapshot() {
      const list = readProviders(readLlmFileBlock(ctx.cfg.configDir))
      return {
        model: ctx.cfg.llm.model,
        reasoning: ctx.effort,
        ctxCap: ctx.cfg.llm.contextTokens,
        contextTokens: ctx.cfg.llm.contextTokens,
        compactThreshold: ctx.runtime.compactThreshold,
        activeProvider: list.active || null,
        wireFormat: ctx.cfg.llm.wireFormat,
        providers: list.providers.map((p) => ({
          id: p.id,
          ...(p.label ? { label: p.label } : {}),
          ...(p.model ? { model: p.model } : {}),
          baseUrl: p.baseUrl,
          wireFormat: p.wireFormat,
        })),
      }
    },
    setSessionConfig(provider) {
      ctx.sessionConfig = provider
    },
    reconfigure(patch) {
      // Settings read PER CALL take effect now; settings the ctx.kernel holds take effect
      // on the next run. The caller is told which, so the interface can say so.
      const applied: string[] = []
      const nextRun: string[] = []
      if (
        patch.provider ||
        patch.contextTokens !== undefined ||
        patch.autoCompact !== undefined ||
        patch.compactThreshold !== undefined
      ) {
        // Every conversation's in-flight summary was built against the old
        // settings; none of them may land after this change.
        for (const state of ctx.states.values()) ctx.abortSummary(state)
      }

      if (patch.shell !== undefined) {
        // `runShell` resolves the shell from the environment on every call, so this
        // is in force for the very next tool call.
        process.env.WAW_SHELL_EXECUTABLE = patch.shell
        applied.push('shell')
      }
      if (patch.leading !== undefined) {
        // Reported only if it took: claiming a change that was refused is how a
        // panel ends up lying about what it did.
        if (setLeading(patch.leading)) applied.push('leading')
      }
      if (patch.theme) {
        if (applyTheme(patch.theme).length > 0) applied.push('theme')
      }
      if (patch.themeMode) {
        // 'auto' cannot be resolved synchronously (it is a round trip to the
        // terminal), so a panel switch to it keeps the current variant and lets
        // the boot-time detector own it. The explicit modes apply here.
        if (patch.themeMode !== 'auto' && setThemeMode(patch.themeMode)) applied.push('theme')
        ctx.cfg.theme = patch.themeMode
      }
      if (patch.outputStyle !== undefined && isOutputStyle(patch.outputStyle)) {
        // The system prompt is assembled per run from ctx.cfg, so the new layout
        // reaches the next run without rebuilding the kernel — and the run that is
        // already streaming keeps the prompt it started with.
        ctx.cfg.outputStyle = patch.outputStyle
        nextRun.push('outputStyle')
      }
      if (patch.provider) {
        // Switching means llm.active points at a DIFFERENT entry of the catalogue the
        // file already holds — the panel CHOOSES a provider, it does not edit one. The
        // catalogue and the pointer are resolved into the single flat block the ctx.kernel
        // reads, so nothing downstream of config has to learn about lists.
        // The catalogue comes from the FILE, not from `ctx.cfg.llm`: that is the resolved
        // entry in force (a flat block), so reading the catalogue out of it would only
        // ever find the one provider the ctx.kernel is already using — and switching would
        // have nothing to switch to.
        const list = readProviders(readLlmFileBlock(ctx.cfg.configDir))
        const chosen = list.providers.find((p) => p.id === patch.provider)
        if (chosen) {
          Object.assign(ctx.cfg.llm, {
            model: chosen.model ?? ctx.cfg.llm.model,
            wireFormat: chosen.wireFormat,
            ...(chosen.baseUrl ? { baseUrl: chosen.baseUrl } : {}),
            ...(chosen.apiKey ? { apiKey: chosen.apiKey } : {}),
          })
          // Only the next run picks it up: the ctx.kernel holds the provider it resolved.
          ctx.runtime.llm = resolveLlm(ctx.cfg, () => ctx.effort)
          nextRun.push('provider (' + chosen.id + ')')
        } else {
          // A switch to an id that is not in the catalogue changed nothing, and saying
          // otherwise would have the panel report a switch that did not happen.
          return { applied, nextRun, saveError: 'unknown provider: ' + patch.provider }
        }
      }
      if (patch.contextTokens !== undefined) {
        ctx.cfg.llm.contextTokens = patch.contextTokens
        ctx.runtime.contextTokens = patch.contextTokens
        nextRun.push('context budget')
      }
      if (patch.autoCompact !== undefined) {
        ctx.cfg.llm.autoCompact = patch.autoCompact
        ctx.runtime.autoCompact = patch.autoCompact
      }
      if (patch.compactThreshold !== undefined) {
        const next = Math.min(0.85, Math.max(0.1, patch.compactThreshold))
        ctx.cfg.llm.compactThreshold = next
        ctx.runtime.compactThreshold = next
      }
      if (patch.autoCompact !== undefined || patch.compactThreshold !== undefined)
        nextRun.push('compaction')

      ctx.emitStats(ctx.activeState() ?? ctx.EMPTY_STATE, { reason: 'run' })

      const saved = patch.persist
        ? saveConfig(ctx.cfg.configDir, patch.persist)
        : { ok: true as const }
      return { applied, nextRun, ...(saved.ok ? {} : { saveError: saved.reason }) }
    },
    panelSettings() {
      return {
        // The shell is read from the environment per tool call, so this IS the value in
        // force for the next one. Asked of the resolver rather than defaulted here:
        // the fallback is per-platform, and a literal 'pwsh' showed a Linux session a
        // setting it was not using.
        shell: resolveShellTarget().name,
        leading: String(STREAM_LEADING),
        // What the panel should show: the configured intent, not the resolved
        // variant — 'auto' stays 'auto' even though a variant is in force.
        theme: ctx.cfg.theme ?? 'auto',
        autoCompact: ctx.runtime.autoCompact ? 'on' : 'off',
        threshold: Math.round(ctx.runtime.compactThreshold * 100) + '%',
      }
    },
    async providerModels() {
      const p = activeProvider(readProviders(readLlmFileBlock(ctx.cfg.configDir)))
      if (!p?.baseUrl) return { ok: false, models: [], reason: 'this provider has no endpoint' }
      const res = await probeRemoteModels({
        baseUrl: p.baseUrl,
        ...(p.apiKey ? { apiKey: p.apiKey } : {}),
        wireFormat: p.wireFormat,
      })
      // The probe answers `ok` for a reachable endpoint; a list it could not fetch comes
      // back with `error`, and that is what the panel shows instead of an empty list.
      return res.ok
        ? { ok: true, models: res.models.map((m) => m.id) }
        : { ok: false, models: [], reason: res.error ?? 'the endpoint did not answer' }
    },
  }
}
