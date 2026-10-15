/** Shared host wire shapes (HTTP JSON body + stdio line protocol). */

export type HostInbound =
  | { type: 'run'; prompt: string }
  | { type: 'queue'; text: string }
  | { type: 'respond'; id: string; answer: string }
  | { type: 'cancel' }
  | { type: 'new_session' }
  | { type: 'compact' }
  | { type: 'set_reasoning'; effort: string }
  | { type: 'set_module'; id: string; enabled: boolean }
  | { type: 'ping' }

export type HostOutbound =
  | { type: 'ready' }
  | { type: 'pong' }
  | { type: 'event'; event: unknown }
  | { type: 'ok'; op: string; result?: unknown }
  | { type: 'error'; message: string; op?: string }
