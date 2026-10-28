/**
 * Observability: what each model turn actually cost.
 *
 * The web runtime persists a `WawSessionRun` row per run and logs every request
 * through `@waw/logger`; the TUI has neither a database nor a request id, so the
 * equivalent is a per-session JSONL ledger under `<configDir>/runs/`. One line
 * per turn keeps it append-only and readable with `tail -f`.
 *
 * WHY IT IS A PLUGIN
 *
 * Writing on every turn is I/O the kernel should not force on every caller. A
 * user who does not want a ledger switches the module off, and the `turnStart` /
 * `turnEnd` stages become no-ops — the same switch that hides any other
 * mechanism.
 *
 * The stages are OBSERVATIONAL by contract: neither can change the transcript or
 * the decision to continue.
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { BundledPlugin } from '../../plugin/bundled.js'
import type { TurnEndInput, TurnStartInput } from '../../agent/pipelines.js'
import { sessionKey } from '../plan-goal/store.js'

const OBSERVABILITY_MODULE_ID = 'observability'

/** A started round, waiting for its end. */
interface RoundStart {
  at: number
}

/** The ledger line. Exported for tests; the shape is the whole contract. */
export interface RunLine {
  at: string
  round: number
  durationMs: number
  toolCalls: number
  textChars: number
}

export function buildRunLine(input: TurnEndInput, startedAt: number, endedAt: number): RunLine {
  return {
    at: new Date(endedAt).toISOString(),
    round: input.round,
    durationMs: Math.max(0, endedAt - startedAt),
    toolCalls: input.toolCalls,
    textChars: input.text.length,
  }
}

export function runsDir(configDir: string): string {
  return join(configDir, 'runs')
}

export function runLedgerPath(configDir: string, id?: string): string {
  return join(runsDir(configDir), `${sessionKey(id)}.jsonl`)
}

export const observabilityPlugin: BundledPlugin = {
  name: OBSERVABILITY_MODULE_ID,
  summary: '每回合耗时/工具数落盘（<configDir>/runs/<session>.jsonl）',
  factory(api, host) {
    api.modules.declare({
      id: OBSERVABILITY_MODULE_ID,
      summary:
        'Observability：每个模型回合结束后往 <configDir>/runs/<session>.jsonl 追加一行（轮次、耗时、工具数、文本长度）。关掉则不写。',
      owns: { pipelines: ['turnStart', 'turnEnd'] },
    })
    const started = new Map<string, RoundStart>()
    const key = (input: TurnStartInput | TurnEndInput): string =>
      `${sessionKey(input.sessionId)}:${input.round}`
    const ledger = (id?: string): string => runLedgerPath(host.paths.configDir, id)

    const write = (line: RunLine, id?: string): void => {
      const file = ledger(id)
      // Fire-and-forget on purpose: a ledger write must never stall or fail a
      // turn. The bridge only guards SYNCHRONOUS throws, so the rejection is
      // handled here.
      void (async () => {
        await mkdir(runsDir(host.paths.configDir), { recursive: true })
        await appendFile(file, `${JSON.stringify(line)}\n`, 'utf8')
      })().catch(() => {
        /* a missing ledger is not a run failure */
      })
    }

    const startStage = api.modules.insertStage('turnStart', {
      id: OBSERVABILITY_MODULE_ID,
      stage: (input: TurnStartInput, next: (i: TurnStartInput) => TurnStartInput) => {
        if (api.modules.isEnabled(OBSERVABILITY_MODULE_ID)) {
          // A long-lived process accumulates aborted rounds; bound the map.
          if (started.size > 200) started.clear()
          started.set(key(input), { at: Date.now() })
        }
        return next(input)
      },
    })
    if (!startStage.ok) {
      throw new Error(`observability turnStart could not be installed: ${startStage.reason}`)
    }
    const endStage = api.modules.insertStage('turnEnd', {
      id: OBSERVABILITY_MODULE_ID,
      stage: (input: TurnEndInput, next: (i: TurnEndInput) => void) => {
        if (api.modules.isEnabled(OBSERVABILITY_MODULE_ID)) {
          const round = started.get(key(input))
          started.delete(key(input))
          if (round) write(buildRunLine(input, round.at, Date.now()), input.sessionId)
        }
        return next(input)
      },
    })
    if (!endStage.ok) {
      throw new Error(`observability turnEnd could not be installed: ${endStage.reason}`)
    }
  },
}
