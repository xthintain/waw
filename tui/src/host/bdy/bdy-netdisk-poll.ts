/**
 * Baidu's device-code poll has no status field: "still waiting" arrives as an
 * RPC *error* (`oauth error authorization_pending: …`), exactly like a real
 * failure. The web page swallows every error as pending and lets a denied or
 * expired login spin until a five-minute deadline — the desktop maps the codes
 * instead, so the panel can stop and say what happened.
 */
export type NetdiskPollState = 'pending' | 'slow_down' | 'expired' | 'denied' | 'other'

export function classifyNetdiskPollError(message: string): NetdiskPollState {
  const text = message.toLowerCase()
  if (text.includes('authorization_pending')) return 'pending'
  if (text.includes('slow_down')) return 'slow_down'
  if (text.includes('expired_token') || text.includes('device code expired')) return 'expired'
  if (
    text.includes('access_denied') ||
    text.includes('authorization_denied') ||
    text.includes('user denied')
  ) {
    return 'denied'
  }
  return 'other'
}
