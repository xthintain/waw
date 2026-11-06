/**
 * Which task-chain book a plan belongs to.
 *
 * Derived, never stored: kind + weight already say what the work is, so a plan
 * whose weight is raised from standard to deep changes route without a
 * migration. The ids are repeated in `agent/system-prompt.ts` (the router names
 * them so the model knows what to read first); this module is the mapping the
 * plan summary exposes, so the model sees the same answer at the work item.
 */
import type { PlanKind, PlanWeight } from '../plan-goal/store.js'

export const PLAYBOOK_IDS = {
  onboard: 'waw-playbook-onboard',
  diagnose: 'waw-playbook-diagnose',
  deliver: 'waw-playbook-deliver',
  deepChange: 'waw-playbook-deep-change',
  buildSpec: 'waw-playbook-build-spec',
  verifyRelease: 'waw-playbook-verify-release',
  observe: 'waw-playbook-observe',
  orchestrate: 'waw-playbook-orchestrate',
} as const

export type PlaybookId = (typeof PLAYBOOK_IDS)[keyof typeof PLAYBOOK_IDS]

/**
 * The default route for a plan.
 *
 * - quick is always `deliver`: the three-step plan has no room for a longer
 *   chain, and the deliver book names the upgrade points.
 * - problem stays `diagnose` even when deep: the deep rows (blast radius,
 *   observability, rollback) are the same incident discipline.
 * - project/standard is `build-spec` (requirements → principles → skeleton);
 *   project/deep is a migration-shaped change and takes `deep-change`.
 * - feature/deep is `deep-change`; feature/standard is `deliver`.
 */
export function playbookForPlan(kind: PlanKind, weight: PlanWeight = 'standard'): PlaybookId {
  if (weight === 'quick') return PLAYBOOK_IDS.deliver
  if (kind === 'problem') return PLAYBOOK_IDS.diagnose
  if (weight === 'deep') return PLAYBOOK_IDS.deepChange
  if (kind === 'project') return PLAYBOOK_IDS.buildSpec
  return PLAYBOOK_IDS.deliver
}
