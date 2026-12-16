import type { TuiNotice } from '@waw/shared-types'

export type LocalNoticeInput = {
  kind?: TuiNotice['kind']
  severity: TuiNotice['severity']
  title: string
  data?: TuiNotice['data']
  final?: boolean
}

export function errorNotice(title: string, error = title, reason = title): LocalNoticeInput {
  return { severity: 'error', title, data: { error, reason } }
}

export function warnNotice(title: string, error = title, reason = title): LocalNoticeInput {
  return { severity: 'warn', title, data: { error, reason } }
}
