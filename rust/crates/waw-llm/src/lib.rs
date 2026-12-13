//! `waw-llm`: LLM provider abstraction and streaming wire adapters.
//!
//! Batch 1 implements the two wires the Hub actually serves today:
//!
//! - **OpenAI Chat Completions** ([`openai_chat`]) — request body, SSE parsing,
//!   usage frame, tool-call deltas, `[DONE]` / EOF finish.
//! - **Anthropic Messages** ([`anthropic`]) — content-block translation, strict
//!   tools, split usage accounting, `message_stop` / EOF finish.
//!
//! The shared machinery mirrors `packages/llm-compat`:
//!
//! | Concern | Module |
//! | --- | --- |
//! | Provider trait, profiles, stream items | [`types`] |
//! | Observable error text, retry classification | [`error`] |
//! | Incremental SSE decoding (chunk-boundary safe) | [`sse`] |
//! | Reasoning/sampling dialect mapping | [`reasoning`] |
//! | Tool schemas, wire names, tool-choice inference | [`tools`] |
//! | History flattening / image stripping | [`messages`] |
//! | Retry policy, retraction accounting | [`retry`] |
//! | Request deadline, idle timeout, cancellation | [`transport`], [`cancel`] |
//!
//! Guards from the audit apply here:
//! - API keys never enter logs or error text; [`types::ApiKey`]'s `Debug` is
//!   redacted (A-14).
//! - Streaming cancellation mirrors the `AbortSignal` contract: the reader
//!   wakes, the request is dropped, and no finish item is invented (A-07).
//! - A tool call whose arguments did not arrive complete is dropped and named
//!   on the finish item instead of being executed (A-07).
//!
//! Not implemented in this crate: `openai_responses` and `gemini_native`
//! adapters. The registry rejects them with the existing Node error text rather
//! than pretending their dialects are chat completions.

pub mod anthropic;
pub mod anthropic_body;
pub mod cancel;
pub mod endpoint;
pub mod error;
pub mod messages;
pub mod openai_chat;
pub mod reasoning;
pub mod registry;
pub mod retry;
pub mod sse;
pub mod think;
pub mod tools;
pub mod transport;
pub mod truncated;
pub mod types;

pub use anthropic::{build_anthropic_body, AnthropicMessagesProvider, PreparedAnthropicRequest};
pub use cancel::CancellationToken;
pub use endpoint::{build_upstream_url, normalize_wire_format, wire_format_name};
pub use error::{http_error_body_text, ErrorKind, LlmError, WireMismatch};
pub use messages::{prepare_messages_for_wire, strip_historical_images};
pub use openai_chat::{build_openai_chat_body, OpenAiChatProvider};
pub use reasoning::{
    apply_reasoning_to_body, apply_sampling_to_body, infer_reasoning_dialect,
    is_local_or_private_llm_host, is_loopback_llm_host, is_private_lan_llm_host,
    is_self_hosted_chat_preset, parse_reasoning_dialect, ReasoningContext, ReasoningDialect,
};
pub use registry::ProviderRegistry;
pub use retry::{
    llm_retry_delay_ms, RetryPolicy, StreamRetraction, LLM_RETRY_ATTEMPTS, LLM_RETRY_BASE_MS,
    LLM_RETRY_MAX_MS,
};
pub use sse::{decode_all, SseDecoder, SseEvent};
pub use tools::{
    collect_canonical_tool_names, ensure_strict_json_schema, infer_tool_choice,
    is_wire_safe_tool_name, prepare_openai_tools, prepare_strict_openai_tools,
    sanitize_wire_tool_name, strict_tool_parameters, to_anthropic_tool_choice,
    wire_tool_name_map_from_context, WireToolNameMap,
};
pub use transport::{HttpRequest, HttpResponse, ReqwestTransport, Transport};
pub use truncated::close_truncated_json;
pub use types::{
    ApiKey, Finish, FinishEnd, LlmRequest, LlmStream, OpenAiTool, Provider, ProviderProfile,
    RepairPredicate, StreamItem, Timeouts, ToolChoice, INCOMPLETE_TOOL_CALL_REASON,
    MAX_OUTPUT_TOKENS,
};
