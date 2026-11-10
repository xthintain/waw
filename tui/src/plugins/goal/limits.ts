/**
 * How many automatic continuation rounds a goal may take.
 *
 * Borrowed from DeepSeek Harness's `defaultMaxGoalRounds` (256). Goal rounds
 * are admitted only after a text-only round, so this is not a progress score:
 * it is the runaway guard that stops a goal the model neither completes nor
 * reports as blocked from billing forever. A goal that hits it is persisted as
 * `paused` with `pauseReason: 'max_iterations'`, and the person can resume it
 * with a fresh budget.
 *
 * Lives beside the goal type rather than in pursuit: the cap is part of what a
 * goal IS, and both the work source and the prompt need to read the same
 * number.
 */
export const MAX_GOAL_ITERATIONS = 256
