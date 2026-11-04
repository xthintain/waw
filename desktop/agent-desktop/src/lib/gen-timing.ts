/**
 * Deltas separated by more than this are different generation bursts.
 *
 * The agent pauses between bursts to run tools, wait for approvals or answer a
 * HITL question; that time is not generation and must not dilute tok/s.
 */
export const GEN_BURST_GAP_MS = 1500
