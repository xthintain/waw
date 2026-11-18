/**
 * The eleven pipeline seams, typed.
 *
 * `core/pipeline-names.ts` owns the NAMES — it must not import the LLM or the
 * feed. This file owns the SHAPES, and it is allowed to know both.
 *
 * EVERY CHAIN'S TERMINAL IS THE BEHAVIOUR THAT EXISTED BEFORE THE SEAM. With no
 * stage inserted `run(x)` is the old code path, which is what makes the migration
 * behaviour-preserving: a session with no plugins executes the same functions it
 * did before this file existed, not a parallel implementation of them.
 *
 * SYNCHRONOUS ON PURPOSE. `core/chain.ts` stays synchronous; a seam whose work is
 * asynchronous returns a Promise in its output slot (see `toolCall`), so the
 * engine never needed to learn about async. Background work belongs to the plugin
 * and is started from a `turnEnd` / `continuation` stage, not awaited by the loop.
 */
import { createChain, type Chain } from '../core/chain.js'
import type { LlmMessage, LlmStreamItem, LlmUserContent } from '@waw/llm-compat'
import type { AgentEvent } from '../feed/events.js'
import type { StreamBlock, TurnAttachment } from './types.js'
import type { ToolCallChain } from './tool-executor.js'

/** `inputEnrich` — a user turn on its way into the run. */
export interface InputEnrich {
  prompt: string
  sessionId?: string
  /**
   * The run's history. A stage may append attachments, memory hits or recall
   * notes; the returned array replaces the run's history (the runner keeps the
   * same array identity by splicing, because the feed holds a reference to it).
   */
  messages: LlmMessage[]
  /** The files sent with this turn, already resolved by the host. */
  attachments?: TurnAttachment[]
  /**
   * The user turn's content, when a mechanism built it (the attachment plugin
   * inlines images and names non-image paths). Absent means the runner sends the
   * typed text only — which is what "the attachment mechanism is off" means.
   */
  content?: LlmUserContent
}

/** `promptBuild` input: the base instructions plus the sections that contribute. */
export interface PromptBuildInput {
  base: string
  /**
   * Section id → text. `agents` is the project-memory block; plugins add their
   * own ids. An empty/whitespace value contributes nothing.
   */
  sections: Record<string, string>
}

/** `promptBuild` output: the assembled prompt, plus the sections that were used. */
export interface PromptBuildOutput {
  prompt: string
  sections: Record<string, string>
}

/** `turnStart` — just before one model turn. */
export interface TurnStartInput {
  /** 1-based round within this run. */
  round: number
  messages: LlmMessage[]
  systemPrompt?: string
  /** The conversation this round belongs to (per-session observability). */
  sessionId?: string
}

/** `toolApproval` — what the policy says about one tool call. */
export interface ToolApprovalInput {
  tool: string
  args: unknown
  callId: string
}

/**
 * The four answers.
 *
 * `detect` is the default and means "whatever the tool itself reported": the
 * executor raises an approval marker only for calls that need one, and every
 * other call simply runs. A stage returns `allow` / `deny` to overrule that, or
 * `ask` to force a prompt for a call the tool did not flag.
 */
export type ToolApprovalDecision = 'detect' | 'allow' | 'deny' | 'ask'

/** `compactionPolicy` — whether this turn may compact, and how hard. */
export interface CompactionInput {
  used: number
  limit: number
  /** The soft threshold as a fraction (0.85 by default). */
  threshold: number
  /** The hard limit was crossed and a synchronous pass is still allowed. */
  hard: boolean
  /** The soft pass is eligible this turn (mode + threshold + not already compacted). */
  soft: boolean
}

export type CompactionDecision = 'skip' | 'soft' | 'hard'

/** `turnEnd` — one model turn (plus its tools) is done. Observational only. */
/**
 * Why a model round ended.
 *
 * The wire's own terminator decides: `end_turn` means the model finished its
 * turn, `truncated` / `paused` / `stream_broken` mean the turn did not finish
 * and was resumed, `blocked` means the provider refused. `no_tool_calls` is the
 * fallback for a gateway that sent no finish item, where the old prose-only
 * rule still applies.
 */
export type TurnEndReason =
  | 'tool_calls'
  | 'queued'
  | 'continuation'
  | 'continue'
  /** The provider's own terminator said the turn ended (`end_turn` / `stop`). */
  | 'end_turn'
  /** No finish item at all: the old "prose and nothing else" stop. */
  | 'no_tool_calls'
  /** The output budget ended the answer; the loop resumed it. */
  | 'truncated'
  /** Anthropic `pause_turn`; the loop resumed it. */
  | 'paused'
  /** The stream closed before its protocol terminator; the loop resumed it. */
  | 'stream_broken'
  /** A tool call's arguments were cut; the round was dropped and re-asked. */
  | 'incomplete_tool_call'
  /** The provider refused or filtered the answer. */
  | 'blocked'

/** What the continuation seam decided, when it ran. */
export type ContinuationSource = 'goal' | 'plan' | 'continue' | 'stop'

export interface TurnEndInput {
  round: number
  messages: LlmMessage[]
  /** The assistant text produced this turn, trimmed. */
  text: string
  /** How many tool calls this turn executed. */
  toolCalls: number
  /** The conversation this round belongs to (per-session observability). */
  sessionId?: string
  /** Why this round ended, and therefore what the loop does next. */
  reason?: TurnEndReason
  /** The continuation seam's answer (goal/plan drove it, or nothing did). */
  continuation?: ContinuationSource
  /** Provider accounting for this round, when the endpoint reported it. */
  usage?: { promptTokens?: number; completionTokens?: number }
  /** How the wire ended — `eof` means its terminator never arrived. */
  finish?: { stopReason?: string; end: 'message_stop' | 'done' | 'completed' | 'eof' }
}

/** `runEnd` — the whole run is over, normally or not. Observational only. */
export interface RunEndInput {
  sessionId?: string
  rounds: number
  toolCalls: number
  durationMs: number
  outcome: 'done' | 'aborted' | 'error'
  /** The terminal reason, for a run that completed normally. */
  reason?: string
  error?: string
}

/** `continuation` — the loop's stop/continue decision. */
export interface ContinuationInput {
  round: number
  /** Tool calls the model asked for in THIS round. */
  toolCalls: number
  /** Interjections are still queued. */
  queued: boolean
  /**
   * Continuation prompts already injected in this run (0 on the user's first
   * turn). Pursuit's ceilings and its "has this nudge produced any work yet?"
   * guard count NUDGES, not rounds: a goal/plan that works for ten rounds and
   * then stops has taken no continuation at all.
   */
  iteration?: number
  /**
   * Tool calls executed since the last injected prompt (this round included).
   * `roundToolCalls` in pursuit's counterpart of web's `iterationCount`: web
   * resets it when a continuation starts a new runner pass, so a model that
   * stopped right after working is nudged, and only a model that answered a
   * nudge with text alone is left alone.
   */
  iterationToolCalls?: number
  /**
   * The conversation this round belongs to. Pursuit (goal / plan auto-continue)
   * is per-session state, so the decision cannot be made from the round alone.
   */
  sessionId?: string
}

export interface ContinuationDecision {
  continue: boolean
  /**
   * A message to inject before the next turn. Implies `continue`; when absent the
   * loop keeps its old rule (continue only if there is tool work or a queue).
   */
  inject?: string
  /** Which mechanism made the call — pursuit annotates its own nudges. */
  source?: 'goal' | 'plan'
  /**
   * Shown to the user when the run stops. A mechanism that declines to continue
   * an active task has to say so: a silent stop with the plan still open reads
   * like a crash.
   */
  notice?: string
}

/** `wakeInject` — before the run starts. */
export interface WakeInject {
  sessionId?: string
  messages: LlmMessage[]
}

/** The whole set. A composition builds one and hands it to the runner and bridge. */
export interface AgentPipelines {
  itemToBlock: Chain<LlmStreamItem, StreamBlock | null>
  toolCall: ToolCallChain
  inputEnrich: Chain<InputEnrich, InputEnrich | Promise<InputEnrich>>
  promptBuild: Chain<PromptBuildInput, PromptBuildOutput>
  /**
   * The stage may return a promise: a mechanism that reads its state from disk
   * (the plan snapshot) must be able to inject before the model turn, and the
   * runner awaits the chain. Synchronous stages keep working unchanged.
   */
  turnStart: Chain<TurnStartInput, TurnStartInput | Promise<TurnStartInput>>
  toolApproval: Chain<ToolApprovalInput, ToolApprovalDecision>
  compactionPolicy: Chain<CompactionInput, CompactionDecision>
  turnEnd: Chain<TurnEndInput, void>
  runEnd: Chain<RunEndInput, void>
  continuation: Chain<ContinuationInput, ContinuationDecision | Promise<ContinuationDecision>>
  wakeInject: Chain<WakeInject, WakeInject>
  eventOut: Chain<AgentEvent, AgentEvent | null>
}

export interface AgentPipelineDeps {
  /** The stream → block chain (its terminal is `itemBlock`). */
  itemToBlock: Chain<LlmStreamItem, StreamBlock | null>
  /** The executor's own chain (its terminal routes the call). */
  toolCall: ToolCallChain
  /**
   * Assemble a prompt from a base and its sections.
   *
   * Injected because the `prompt` module's switch lives in the connector: with it
   * off the project block is not injected at all. A terminal that hard-coded the
   * concatenation would make the switch unreachable from here.
   */
  assemblePrompt: (base: string, sections: Record<string, string>) => string
}

/** The behaviour each seam had before it was a seam. */
export const DEFAULT_COMPACTION = (i: CompactionInput): CompactionDecision =>
  i.hard ? 'hard' : i.soft ? 'soft' : 'skip'

export const DEFAULT_CONTINUATION = (i: ContinuationInput): ContinuationDecision => ({
  continue: i.toolCalls > 0 || i.queued,
})

export const DEFAULT_APPROVAL = (): ToolApprovalDecision => 'detect'

/** Build all eleven chains. Each one is the identity unless a plugin changes it. */
export function createAgentPipelines(deps: AgentPipelineDeps): AgentPipelines {
  return {
    itemToBlock: deps.itemToBlock,
    toolCall: deps.toolCall,
    inputEnrich: createChain<InputEnrich, InputEnrich | Promise<InputEnrich>>((input) => input),
    promptBuild: createChain<PromptBuildInput, PromptBuildOutput>((input) => ({
      prompt: deps.assemblePrompt(input.base, input.sections),
      sections: input.sections,
    })),
    turnStart: createChain<TurnStartInput, TurnStartInput | Promise<TurnStartInput>>(
      (input) => input,
    ),
    toolApproval: createChain<ToolApprovalInput, ToolApprovalDecision>(DEFAULT_APPROVAL),
    compactionPolicy: createChain<CompactionInput, CompactionDecision>(DEFAULT_COMPACTION),
    turnEnd: createChain<TurnEndInput, void>(() => undefined),
    runEnd: createChain<RunEndInput, void>(() => undefined),
    continuation: createChain<
      ContinuationInput,
      ContinuationDecision | Promise<ContinuationDecision>
    >(DEFAULT_CONTINUATION),
    wakeInject: createChain<WakeInject, WakeInject>((input) => input),
    eventOut: createChain<AgentEvent, AgentEvent | null>((event) => event),
  }
}
