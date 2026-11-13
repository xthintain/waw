/**
 * What a tool tells the model about itself.
 *
 * A definition has two halves: `description` (what the tool is) and `usage`
 * (when to reach for it, and what not to do). Only the first half ever reached
 * the wire — the `/tools` UI read `usage`, the provider never did — so every
 * "use me when…" note written in a tool file was invisible to the model. Both
 * serializers (registry and run surface) go through here, so a tool cannot be
 * offered with half its instructions.
 *
 * The note is labelled rather than concatenated bare: descriptions are already
 * paragraphs, and the model must be able to tell "what it does" from "how to
 * use it".
 */
import type { ToolDefinition } from './types.js'

export function toolDescription(
  definition: Pick<ToolDefinition, 'description' | 'usage'>,
): string | undefined {
  const description = definition.description?.trim()
  const usage = definition.usage?.trim()
  if (!usage) return description
  if (!description) return usage
  return `${description}\n\n用法：${usage}`
}
