// Static-file path handling for waw-service.mjs, kept pure so it can be tested
// on any platform (the win32 branch runs in tests via path.win32).
import nodePath from 'node:path';

/**
 * Decode the request pathname. Returns null when the URL or its percent
 * encoding is invalid — `decodeURIComponent('/%')` throws URIError, and inside
 * the only-entry process that used to kill the whole stack.
 */
export function decodeRequestPath(rawUrl) {
  try {
    return decodeURIComponent(new URL(rawUrl ?? '/', 'http://localhost').pathname);
  } catch {
    return null;
  }
}

/**
 * Map a decoded pathname to a file inside webDist, or null when it escapes.
 *
 * `path.relative` is the boundary check: it returns an absolute path across
 * drives and a `..`-prefixed path for traversal, so both are rejected. On
 * Windows a decoded `\` also traverses, which join/relative normalise.
 */
export function resolveStaticFile(webDist, pathname, pathModule = nodePath) {
  if (!pathname || pathname.includes('\0')) return null;
  const file = pathModule.join(webDist, pathname);
  const rel = pathModule.relative(webDist, file);
  if (rel === '..' || rel.startsWith(`..${pathModule.sep}`) || pathModule.isAbsolute(rel)) {
    return null;
  }
  return file;
}
