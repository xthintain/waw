import { describe, expect, it } from 'vitest'
import { systemdEnvArgs } from '../src/workflow/worker/spawn-workflow-worker'

describe('systemdEnvArgs', () => {
  it('forwards every variable by name and never leaks its value into argv', () => {
    const args = systemdEnvArgs({
      JWT_SECRET: 'super-secret-value',
      DATABASE_URL: 'postgres://user:pass@localhost/db',
      'SENTRY-TRACE': 'not-a-valid-name',
      PATH: '/usr/bin',
    })
    expect(args).toEqual(['--setenv=JWT_SECRET', '--setenv=DATABASE_URL', '--setenv=PATH'])
    expect(args.join(' ')).not.toContain('super-secret-value')
    expect(args.join(' ')).not.toContain('postgres://')
  })

  it('is empty for an empty environment', () => {
    expect(systemdEnvArgs({})).toEqual([])
  })
})
