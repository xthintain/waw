/**
 * Tone → terminal colour — the single place an annotated tone becomes a colour.
 *
 * It lives apart from `Stream.tsx` (which had grown to 880 lines with this as
 * its second declaration) because it is a data decision with no React in it, and
 * because both the stream and any future surface that draws annotated lines must
 * agree on what a tone looks like. A tone missing here falls through to the body
 * ink: it renders, looks plausible, and is silently uncoloured.
 *
 * `name` deliberately reuses the tool blue — a name is a name, whether it is a
 * module in a fence or the `shell::exec` badge on a tool row — and `comment`
 * reuses the dim grey, so the syntax set adds four colours, not nine.
 */
import { theme } from '../theme.js'
import type { Tone } from './annotate.js'

/** Every tone, in one list, so a new tone cannot be forgotten by its consumer. */
export const ALL_TONES: readonly Tone[] = [
  'text',
  'dim',
  'hl',
  'code',
  'heading',
  'accent',
  'note',
  'warn',
  'danger',
  'ok',
  'rule',
  'value',
  'kw',
  'name',
  'str',
  'num',
  'comment',
  'flag',
  'out',
]

export function toneColor(t: Tone): string {
  switch (t) {
    case 'dim':
    case 'comment':
      return theme.dim
    case 'accent':
      return theme.accent
    case 'warn':
    case 'flag':
      // A shell switch is a caution-shaped thing — it changes what the command
      // does. Reusing `warn` keeps it distinct from the name blue without
      // adding a colour for a single row type.
      return theme.warn
    case 'danger':
      return theme.err
    case 'ok':
      return theme.ok
    case 'note':
      return theme.tool
    case 'rule':
      return theme.line2
    case 'code':
      return theme.tool
    case 'out':
      // Tool output sits below the answer in importance: brighter than the dim
      // chrome, quieter than the body, so a long listing does not compete with
      // the prose around it.
      return theme.out
    case 'name':
      return theme.tool
    case 'str':
      return theme.str
    case 'num':
      return theme.num
    case 'kw':
      return theme.kw
    case 'hl':
      // Drawn reversed (accent background), so it wants dark ink.
      return theme.onAccent
    default:
      return theme.ink
  }
}
