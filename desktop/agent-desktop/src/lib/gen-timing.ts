/**
 * Deltas separated by more than this are different generation bursts.
 *
 * The agent pauses between bursts to run tools, wait for approvals or answer a
 * HITL question; that time is not generation and must not dilute tok/s.
 */
export const GEN_BURST_GAP_MS = 1500

/**
 * A gap between two deltas of the SAME uncommitted buffer is generation time.
 *
 * That buffer only keeps text until a boundary commits it, and a tool call,
 * HITL answer or run end is such a boundary — so the 1.5s burst rule above was
 * also throwing away the legitimate gaps of a slow model (and of a coalescing
 * host), which made tok/s read far too high. Only a genuine stall (machine
 * sleep, debugger, a frozen host) is excluded, and it is excluded by being a
 * new burst.
 */
export const GEN_IDLE_GAP_MS = 30_000
