declare module 'pino-roll' {
  import type { Writable } from 'node:stream'

  export interface PinoRollOptions {
    file: string
    frequency?: string | number
    size?: string | number
    extension?: string
    symlink?: boolean
    mkdir?: boolean
    limit?: { count?: number; removeOtherLogFiles?: boolean }
    dateFormat?: string
  }

  /** pino-roll v4：用于 pino.transport({ target: 'pino-roll', options }) */
  const pinoRoll: (options: PinoRollOptions) => Writable
  export default pinoRoll
}
