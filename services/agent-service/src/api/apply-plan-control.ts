// plan_control 纯业务应用（gateway 薄封装）；用户 slash/UI 免 HITL。
import type { AgentControlMessage, SessionPlan } from '@waw/shared-types'
import type { SessionPlanService } from '../business/plans/session-plan.service'

export function applyPlanControl(
  plans: SessionPlanService,
  sessionId: string,
  userId: string,
  payload: Extract<AgentControlMessage, { type: 'plan_control' }>,
): SessionPlan | null {
  switch (payload.action) {
    case 'create': {
      const objective = payload.objective?.trim()
      if (!objective) throw new Error('plan create requires objective')
      return plans.create({
        sessionId,
        userId,
        objective,
        kind: payload.kind,
        title: payload.title,
      })
    }
    case 'pause':
      return plans.patchStatus(sessionId, userId, 'paused')
    case 'resume':
      return plans.patchStatus(sessionId, userId, 'active')
    case 'done':
      return plans.patchStatus(sessionId, userId, 'done')
    case 'clear':
      plans.clear(sessionId, userId)
      return null
    case 'update_todo': {
      const todoId = payload.todoId?.trim()
      if (!todoId) throw new Error('update_todo requires todoId')
      const plan = plans.editTodo(sessionId, userId, todoId, {
        title: payload.todoTitle,
        status: payload.todoStatus,
      })
      if (!plan) throw new Error('todo not found or no active plan')
      return plan
    }
    case 'delete_todo': {
      const todoId = payload.todoId?.trim()
      if (!todoId) throw new Error('delete_todo requires todoId')
      const plan = plans.deleteTodo(sessionId, userId, todoId)
      if (!plan) throw new Error('todo not found or no active plan')
      return plan
    }
    case 'get':
      return plans.get(sessionId, userId)
    default:
      throw new Error(`unknown plan_control action`)
  }
}
