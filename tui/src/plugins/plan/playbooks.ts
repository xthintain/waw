/**
 * Which task-chain book a plan belongs to——now part of `@waw/plan-core`.
 *
 * Kept as a re-export so existing imports (`./playbooks.js`) and the prompt
 * router keep one stable entry point while the mapping moves to the shared
 * rule layer.
 */
export { PLAYBOOK_IDS, playbookForPlan } from '@waw/plan-core'
export type { PlaybookId } from '@waw/plan-core'
