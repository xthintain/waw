/**
 * A remote project's glyph, with the liveness dot that says whether its agent
 * is actually there.
 *
 * The dot used to be unconditional green — decoration. It now means something:
 * grey while the row is collapsed (or nothing is known), green when the agent
 * answered, red when the probe failed or an observed agent exited. Opening the
 * row is what asks; a collapsed row never contacts the remote host.
 */
import { useEffect } from 'react'
import { isTuiHostConnected } from '../agent/tui-host-api'
import { RemoteIcon } from './RemoteIcon'
import { remoteMarkTitle } from './remote-status-core'
import { ensureRemoteStatusSync, requestRemoteProbe, useRemoteDot } from './remote-status'

/** A double-click must not become two SSH handshakes. */
const PROBE_DEBOUNCE_MS = 700

export function RemoteProjectMark({ location, open }: { location: string; open: boolean }) {
  const { state, health, connectionEpoch } = useRemoteDot(location, open)

  // One global SSE subscription for the whole sidebar; later mounts are no-ops.
  useEffect(() => {
    ensureRemoteStatusSync()
  }, [])

  useEffect(() => {
    if (!open || !isTuiHostConnected()) return
    const timer = setTimeout(() => requestRemoteProbe(location), PROBE_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [open, location, connectionEpoch])

  return (
    <span
      className="project-mark remote"
      data-remote-state={state}
      title={remoteMarkTitle(state, health)}
    >
      <RemoteIcon />
      <i className="live" data-state={state} aria-hidden="true" />
    </span>
  )
}
