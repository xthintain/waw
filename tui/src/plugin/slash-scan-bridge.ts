import type { SlashScanCommand } from './slash-export.js'

export type SlashScanReport = {
  ok: boolean
  checked: number
  commands: Array<SlashScanCommand & { plugin: string }>
  rejected: { plugin: string; name: string; reason: string }[]
  reason?: string
}

let scan: () => Promise<SlashScanReport> = async () => ({
  ok: false,
  checked: 0,
  commands: [],
  rejected: [],
  reason: 'plugin loader not ready',
})

export function setSlashScanner(next: () => Promise<SlashScanReport>): void {
  scan = next
}

export function runSlashScan(): Promise<SlashScanReport> {
  return scan()
}
