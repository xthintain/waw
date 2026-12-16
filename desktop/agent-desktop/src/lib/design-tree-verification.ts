/**
 * Which verification state belongs in the panel.
 *
 * A verification the previous process left running is read back as failed with
 * an `interrupted` issue: the next turn's design-tree snapshot tells the model
 * to verify again, so the panel shows nothing rather than an error the user
 * cannot act on. Real verdicts (including a feature whose check returned no
 * verdict, insufficient code evidence, or a failed integration test) keep their
 * issues and their chip.
 */
import type { DesignIssue, DesignVerification } from '@waw/shared-types'

export function panelIssues(verification: DesignVerification | undefined): DesignIssue[] {
  if (!verification) return []
  return verification.issues.filter((issue) => issue.code !== 'interrupted')
}

export function showsVerification(
  verification: DesignVerification | undefined,
  issues: DesignIssue[],
): verification is DesignVerification {
  if (!verification) return false
  return verification.status !== 'failed' || issues.length > 0
}

/**
 * How many features the last verify actually re-checked, when it was
 * incremental. `null` means the whole tree (no scope, or scope == checked) —
 * the panel then shows just the total.
 */
export function reverifiedCount(verification: DesignVerification | undefined): number | null {
  const scope = verification?.scope
  if (!verification || !scope || scope.length === 0) return null
  return scope.length < verification.checked ? scope.length : null
}
