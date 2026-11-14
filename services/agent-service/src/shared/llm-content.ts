/**
 * OpenAI / vLLM user content block (text or image).
 *
 * The queue in `shared/` must describe queued user messages without importing
 * `business/llm-provider.ts`; the provider re-exports this type so both sides
 * keep one definition.
 */
export type LlmUserContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: string } }
