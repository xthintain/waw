import { executeRun } from '../business/agent-gateway/run-loop'
import { PrismaConversationMemory } from '../business/session/prisma-conversation-memory'
import {
  buildGoalAuditPrompt,
  buildGoalClarifyPrompt,
  buildGoalPursueAfterConfirmPrompt,
  validateGoalObjective,
} from '../business/goals/session-goal.service'
import { findActiveRun } from '../business/agent-gateway/delivery'
// HITL 控制面：Goal 与 Plan 的批准/暂停/继续/放弃。
import { type AgentControlMessage } from '@waw/shared-types'
import { applyPlanControl } from './apply-plan-control'
import { log, type AuthedSocket } from '../business/agent-gateway/shared'
import type { AgentGatewayHost as AgentGateway } from './agent-gateway-context'

export async function handleGoalControl(
  svc: AgentGateway,

  client: AuthedSocket,
  payload: Extract<AgentControlMessage, { type: 'goal_control' }>,
): Promise<void> {
  const userId = client.userId!
  const goals = svc.goals()
  const sessionId = payload.sessionId?.trim()
  if (!sessionId || sessionId === 'new') {
    svc.send(client, {
      type: 'error',
      message: 'goal_control requires an existing session',
      requestId: '',
    })
    return
  }
  const sess = await svc.deps.sessions.get(userId, sessionId)
  if (!sess) {
    svc.send(client, { type: 'error', message: 'session not found', requestId: '' })
    return
  }
  if (svc.deps.memory instanceof PrismaConversationMemory) {
    await svc.deps.memory.hydrate(sessionId, userId)
  }

  let goal = goals.get(sessionId, userId)
  let startRunPrompt: string | null = null

  try {
    switch (payload.action) {
      case 'get':
        break
      case 'set': {
        const objective = validateGoalObjective(payload.objective ?? '')
        goal = goals.setObjective(sessionId, userId, objective)
        break
      }
      case 'pause': {
        const live = findActiveRun(svc, userId, sessionId)
        if (live) {
          live.run.reason = 'user_interrupt'
          live.run.ac.abort()
        }
        goal = goals.pause(sessionId, userId, 'user')
        break
      }
      case 'resume':
      case 'confirm': {
        const cur = goals.get(sessionId, userId)
        if (!cur || cur.status === 'complete' || cur.status === 'cleared') {
          svc.send(client, {
            type: 'error',
            message: 'no resumable goal',
            requestId: '',
          })
          return
        }
        if (payload.action === 'confirm' && cur.status !== 'awaiting_confirm') {
          svc.send(client, {
            type: 'error',
            message: 'goal is not awaiting confirm',
            requestId: '',
          })
          return
        }
        if (
          payload.action === 'resume' &&
          cur.status !== 'paused' &&
          cur.status !== 'interrupted' &&
          cur.status !== 'awaiting_confirm' &&
          cur.status !== 'clarifying' &&
          cur.status !== 'active'
        ) {
          svc.send(client, {
            type: 'error',
            message: `goal status ${cur.status} cannot resume`,
            requestId: '',
          })
          return
        }
        if (
          cur.status === 'clarifying' ||
          (cur.status === 'interrupted' && cur.pursuitPhase === 'clarify')
        ) {
          goal = goals.patch(sessionId, userId, {
            status: 'clarifying',
            pauseReason: undefined,
          })
          startRunPrompt = buildGoalClarifyPrompt(goal?.objective ?? cur.objective)
        } else if (cur.status === 'awaiting_confirm') {
          goal = goals.activateForResume(sessionId, userId)
          startRunPrompt = goal ? buildGoalPursueAfterConfirmPrompt(goal) : null
        } else {
          goal = goals.activateForResume(sessionId, userId)
          startRunPrompt = goal ? buildGoalAuditPrompt(goal) : null
        }
        break
      }
      case 'clear':
        goals.clear(sessionId, userId)
        goal = null
        break
      default:
        svc.send(client, {
          type: 'error',
          message: `unknown goal action: ${String(payload.action)}`,
          requestId: '',
        })
        return
    }
  } catch (err) {
    svc.send(client, {
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      requestId: '',
    })
    return
  }

  svc.send(client, { type: 'goal_updated', sessionId, goal })
  log.info({ sessionId, userId, action: payload.action }, 'goal_control')

  if (startRunPrompt && !findActiveRun(svc, userId, sessionId)) {
    const history = svc.deps.memory.getLlmMessages(sessionId, userId)
    await executeRun(svc, client, {
      sessionId,
      userId,
      history: [],
      resumeMessages: [...history, { role: 'user', content: startRunPrompt }],
    })
  }
}

export async function handlePlanControl(
  svc: AgentGateway,

  client: AuthedSocket,
  payload: Extract<AgentControlMessage, { type: 'plan_control' }>,
): Promise<void> {
  const userId = client.userId!
  const plans = svc.plans()
  const sessionId = payload.sessionId?.trim()
  if (!sessionId || sessionId === 'new') {
    svc.send(client, {
      type: 'error',
      message: 'plan_control requires an existing session',
      requestId: '',
    })
    return
  }
  const sess = await svc.deps.sessions.get(userId, sessionId)
  if (!sess) {
    svc.send(client, { type: 'error', message: 'session not found', requestId: '' })
    return
  }
  if (svc.deps.memory instanceof PrismaConversationMemory) {
    await svc.deps.memory.hydrate(sessionId, userId)
  }

  let plan: ReturnType<typeof plans.get> = null
  try {
    plan = applyPlanControl(plans, sessionId, userId, payload)
  } catch (err) {
    svc.send(client, {
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      requestId: '',
    })
    return
  }

  svc.send(client, { type: 'plan_updated', sessionId, plan })
  log.info({ sessionId, userId, action: payload.action }, 'plan_control')
}
