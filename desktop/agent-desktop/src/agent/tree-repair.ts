/**
 * The unattended repair run for a project whose tree bootstrap failed.
 *
 * The user chose "don't tell me it failed, fix it": a failed `tree.init` or
 * first snapshot opens a conversation titled 工程树自动修复, lets the default
 * model diagnose the project and runs bootstrap again. Two facts keep that
 * safe and are encoded here rather than in the caller:
 *
 *  - the PROMPT is composed by the host, not by this client — this module only
 *    forwards the stage and the error text, so a caller cannot hand the model
 *    arbitrary instructions;
 *  - a project gets at most `MAX_REPAIR_ATTEMPTS` runs. A repair that keeps
 *    failing is a state the user has to see, not a loop.
 */
import { tuiTreeRepair } from './tui-host-api'
import type { TuiTreeRepair } from './tui-types'

/** Two runs: one to diagnose, one after its changes. Then stop and say so. */
export const MAX_REPAIR_ATTEMPTS = 2

export type RepairRequest = {
  location: string
  projectId?: string
  stage: string
  message: string
  nodeCount?: number
}

export type RepairOutcome = {
  ok: boolean
  /** The repair conversation that now exists in this project. */
  sessionId: string | null
  /** False when a previous attempt is still running; wait for its end. */
  started: boolean
  message?: string
}

export function repairExhausted(attempts: number): boolean {
  return attempts >= MAX_REPAIR_ATTEMPTS
}

export async function repairTree(input: RepairRequest): Promise<RepairOutcome> {
  const reply: TuiTreeRepair = await tuiTreeRepair({
    location: input.location,
    stage: input.stage,
    message: input.message,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(typeof input.nodeCount === 'number' ? { nodeCount: input.nodeCount } : {}),
  })
  return {
    ok: reply.ok,
    sessionId: reply.sessionId ?? null,
    started: Boolean(reply.started),
    ...(reply.message ? { message: reply.message } : {}),
  }
}
