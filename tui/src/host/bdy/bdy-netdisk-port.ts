/**
 * The `bdy::*` tools' view of the host's bdy-core child.
 *
 * A pass-through on purpose. The port is declared in the agent layer
 * (`agent/desktop-ports/types.ts`) because the kernel may not import `host/`;
 * this file connects the two and adds nothing — no path rewriting, no retries, no
 * logging. `space` is resolved by Go, and a second opinion here is how a delete
 * would land somewhere the model did not name.
 */
import type {
  BdyNetdiskListing,
  BdyNetdiskMkdir,
  BdyNetdiskPort,
  BdyNetdiskRemoved,
  BdyNetdiskTransfer,
  BdyNetdiskTransferResult,
  BdySpace,
} from '../../agent/desktop-ports/types.js'
import type { BdyService } from './bdy-service.js'

export function bdyNetdiskPort(service: BdyService): BdyNetdiskPort {
  return {
    available: () => service.available(),
    unavailableReason: () => service.unavailableReason(),
    ls: (input: { path?: string; space?: BdySpace }): Promise<BdyNetdiskListing> =>
      service.netdiskLs(input),
    search: (input: { key: string; path?: string; space?: BdySpace }): Promise<BdyNetdiskListing> =>
      service.netdiskSearch(input),
    mkdir: (input: {
      path: string
      parents?: boolean
      space?: BdySpace
    }): Promise<BdyNetdiskMkdir> => service.netdiskMkdir(input),
    rm: (input: {
      path?: string
      paths?: string[]
      space?: BdySpace
    }): Promise<BdyNetdiskRemoved> => service.netdiskRm(input),
    cp: (input: BdyNetdiskTransfer): Promise<BdyNetdiskTransferResult> => service.netdiskCp(input),
    mv: (input: BdyNetdiskTransfer): Promise<BdyNetdiskTransferResult> => service.netdiskMv(input),
  }
}
