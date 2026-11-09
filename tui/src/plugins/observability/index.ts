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
import type {
  RunEndInput,
  TurnEndInput,
  TurnEndReason,
  TurnStartInput,
  ContinuationSource,
} from '../../agent/pipelines.js'
import { sessionKey } from '../session-file.js'

const OBSERVABILITY_MODULE_ID = 'observability'

/** A started round, waiting for its end. */
interface RoundStart {
  at: number
}

/**
 * The ledger is three kinds of line:
 *
 * - `run_start` — a run began (the first round of a user turn);
 * - `turn` — one model round finished, with WHICH tools and WHY it ended;
 * - `run_end` — the run is over, including the failing/aborted cases.
 *
 * The terminal round is recorded like any other. It used to be missing because
 * the loop broke before the turnEnd seam ran, which made a stopped run look
 * like it died right after its last tool call.
 */
export interface RunStartLine {
  type: 'run_start'
  at: string
  round: number
  sessionId?: string
}

export interface TurnLine {
  type: 'turn'
  at: string
  round: number
  durationMs: number
  toolCalls: number
  textChars: number
  reason?: TurnEndReason
  continuation?: ContinuationSource
  usage?: { promptTokens?: number; completionTokens?: number }
  finish?: { stopReason?: string; end: 'message_stop' | 'done' | 'completed' | 'eof' }
}

export interface RunEndLine {
  type: 'run_end'
  at: string
  rounds: number
  toolCalls: number
  durationMs: number
  outcome: 'done' | 'aborted' | 'error'
  reason?: string
  error?: string
}

export type RunLine = RunStartLine | TurnLine | RunEndLine

/** The per-round line. Exported for tests; the shape is the whole contract. */
export function buildRunLine(input: TurnEndInput, startedAt: number, endedAt: number): TurnLine {
  return {
    type: 'turn',
    at: new Date(endedAt).toISOString(),
    round: input.round,
    durationMs: Math.max(0, endedAt - startedAt),
    toolCalls: input.toolCalls,
    textChars: input.text.length,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.continuation ? { continuation: input.continuation } : {}),
    ...(input.usage ? { usage: input.usage } : {}),
    ...(input.finish ? { finish: input.finish } : {}),
  }
}

export function buildRunEndLine(input: RunEndInput, endedAt: number): RunEndLine {
  return {
    type: 'run_end',
    at: new Date(endedAt).toISOString(),
    rounds: input.rounds,
    toolCalls: input.toolCalls,
    durationMs: input.durationMs,
    outcome: input.outcome,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.error ? { error: input.error } : {}),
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
      owns: { pipelines: ['turnStart', 'turnEnd', 'runEnd'] },
    })
    const started = new Map<string, RoundStart>()
    const key = (input: TurnStartInput | TurnEndInput): string =>
      `${sessionKey(input.sessionId)}:${input.round}`
    const ledger = (id?: string): string => runLedgerPath(host.paths.configDir, id)

    // Writes are queued: run_start / turn / run_end are separate async appends
    // to one file, and letting them race can reorder the ledger (a run_end
    // before its final turn) exactly when someone is reading it to diagnose a
    // stop. The queue keeps order at the cost of one promise hop per line.
    let queue: Promise<void> = Promise.resolve()
    const write = (line: RunLine, id?: string): void => {
      const file = ledger(id)
      queue = queue
        .then(async () => {
          await mkdir(runsDir(host.paths.configDir), { recursive: true })
          await appendFile(file, `${JSON.stringify(line)}\n`, 'utf8')
        })
        .catch(() => {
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
          // Round 1 is a new run (a user turn). Recording it separately means a
          // ledger reader never has to infer where one run ends and the next
          // begins — the confusion that made this session's stop look sudden.
          if (input.round === 1) {
            write(
              {
                type: 'run_start',
                at: new Date().toISOString(),
                round: 1,
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
              },
              input.sessionId,
            )
          }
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
    const runEndStage = api.modules.insertStage('runEnd', {
      id: OBSERVABILITY_MODULE_ID,
      stage: (input: RunEndInput, next: (i: RunEndInput) => void) => {
        if (api.modules.isEnabled(OBSERVABILITY_MODULE_ID)) {
          write(buildRunEndLine(input, Date.now()), input.sessionId)
        }
        return next(input)
      },
    })
    if (!runEndStage.ok) {
      throw new Error(`observability runEnd could not be installed: ${runEndStage.reason}`)
    }
  },
}
