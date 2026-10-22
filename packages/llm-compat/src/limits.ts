/**
 * Output cap for wires that require an explicit maximum.
 *
 * There is no "unlimited" value in the Anthropic Messages protocol: max_tokens
 * is mandatory. 393_216 is the largest value the upstream provider accepts
 * (verified: 1_000_000 is rejected with "must be between 0 and 393216"), so it
 * works as the effective no-limit default. Thinking tokens count toward it.
 *
 * The parsers still surface `max_tokens` / `max_output_tokens` stop reasons so
 * a provider with a lower ceiling reports truncation instead of silently
 * ending the turn.
 */
export const MAX_OUTPUT_TOKENS = 393_216
