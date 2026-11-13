/**
 * What `/health` says about this process, and what the desktop expects.
 *
 * The supervisor used to recognise a running host by the shape of `instance`
 * plus, on Linux, the process cmdline. That leaves Windows and macOS without
 * any check at all, so a foreign service on the port could be adopted as ours
 * (and later killed). The service name and protocol are cheap to assert and
 * work on every target; the cmdline check stays as a second gate on Linux.
 */
export const HOST_SERVICE = 'tui-host'

/**
 * Bumped when the event/route contract changes in a way an older desktop cannot
 * read. The supervisor only logs a mismatch; the frontend decides what it can
 * still use.
 */
export const HOST_PROTOCOL = 1
