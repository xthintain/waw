import { execFile } from 'node:child_process'

/**
 * POSIX mode bits are a no-op on Windows (only the read-only bit maps), so
 * `chmod 0600` / `mode: 0o600` leaves credential files readable by whichever
 * inherited ACL the profile dir carries. Tighten the file to the current user
 * with an explicit ACL.
 *
 * Best-effort and asynchronous: a failed icacls (offline system, unusual
 * principal) must not block writing credentials or opening the session db.
 */
export function restrictToCurrentUser(path: string): void {
  if (process.platform !== 'win32') return
  const user = process.env.USERNAME
  if (!user) return
  const principal = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${user}` : user
  execFile('icacls.exe', [path, '/inheritance:r', '/grant:r', `${principal}:F`], () => undefined)
}
