/**
 * The kernel must not know the names of the features on top of it.
 *
 * Before the module system, "which tool does the shell switch hide?" was answered
 * inside `composition.ts` by comparing a tool name to `'shell::exec'`. That works
 * for exactly one feature and has to be edited for the next one — which means a
 * plugin could never own a tool, a pipeline or a prompt section without the kernel
 * learning its name.
 *
 * This test reads the two kernel files as TEXT and refuses those shapes. It is a
 * source check on purpose: the defect is a hard-coded name, so an import list or a
 * runtime assertion would miss it. `agent/pipelines.test.ts` covers the other
 * direction (the seams themselves), and `core/registry.test.ts` covers ownership.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (rel: string): string => readFileSync(join(process.cwd(), rel), 'utf8')

const KERNEL_FILES = {
  composition: 'src/agent/composition.ts',
  runner: 'src/agent/runner.ts',
} as const

describe('the kernel holds no feature name', () => {
  for (const [label, path] of Object.entries(KERNEL_FILES)) {
    const src = read(path)

    it(`${label}: does not import the built-in module declarations`, () => {
      // A kernel that imported `builtinModules` would be able to read a module's
      // id and special-case it — exactly the coupling `owns` removed.
      expect(src).not.toMatch(/modules\/builtin/)
      expect(src).not.toMatch(/\bMODULE_IDS\b/)
    })

    it(`${label}: never names a tool to gate it`, () => {
      // The old hardcode, in the only form that reads as a gate.
      expect(src).not.toContain("'shell::exec'")
      expect(src).not.toContain('"shell::exec"')
    })

    it(`${label}: does not branch on a module id`, () => {
      // Allowed: `connectors.shell.enabled()` — a field of the connector bag the
      // composition built, which is how a kernel asks a CAPABILITY. Forbidden:
      // asking the registry about a module by NAME.
      expect(src).not.toMatch(/\bisEnabled\(\s*['"`]/)
      expect(src).not.toMatch(/\bownerOf(?:Tool|Pipeline|PromptSection|Ui)\(\s*['"`]/)
    })
  }

  it('derives tool visibility from ownership rather than a name list', () => {
    const src = read(KERNEL_FILES.composition)
    expect(src).toMatch(/ownerOfTool\(/)
    expect(src).not.toMatch(/name\s*!==\s*['"`]/)
  })

  it('asks the run loop through chains, not through module lookups', () => {
    // The runner's policy seams arrive as `RunnerDeps` fields. A `modules`
    // reference in the loop would mean a seam could only be used by the kernel.
    const src = read(KERNEL_FILES.runner)
    expect(src).not.toMatch(/\bModuleRegistry\b/)
    expect(src).not.toMatch(/\.isEnabled\(/)
  })
})
