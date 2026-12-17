import { describe, expect, it } from 'vitest'
import { browserOccluded } from './browser-occlusion'

describe('browserOccluded', () => {
  const base = {
    dialog: false,
    palette: false,
    fullTree: false,
    parallel: false,
    taskPanel: false,
    pendingHitl: false,
    dialogRequest: false,
  }

  it('hides the native browser child for HITL approval / request / present overlays', () => {
    expect(browserOccluded(base)).toBe(false)
    expect(browserOccluded({ ...base, pendingHitl: true })).toBe(true)
    expect(browserOccluded({ ...base, dialogRequest: true })).toBe(true)
    expect(browserOccluded({ ...base, dialog: true })).toBe(true)
    expect(browserOccluded({ ...base, palette: true })).toBe(true)
    expect(browserOccluded({ ...base, fullTree: true })).toBe(true)
    expect(browserOccluded({ ...base, parallel: true })).toBe(true)
    expect(browserOccluded({ ...base, taskPanel: true })).toBe(true)
  })
})
