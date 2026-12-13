//! Provider factory for one Hub profile.
//!
//! `openai_chat` and `anthropic_messages` are implemented in Batch 1. The other
//! wire formats keep the exact Node error text (`active provider wire format not
//! supported: …`) instead of silently falling back to chat, because a wrong
//! dialect produces an empty turn rather than a visible failure.

use std::sync::Arc;

use waw_contracts::llm::LlmWireFormat;

use crate::anthropic::AnthropicMessagesProvider;
use crate::endpoint::wire_format_name;
use crate::error::LlmError;
use crate::openai_chat::OpenAiChatProvider;
use crate::transport::{ReqwestTransport, Transport};
use crate::types::{Provider, ProviderProfile};

/// Holds the shared HTTP transport and binds a provider per profile.
pub struct ProviderRegistry {
    transport: Arc<dyn Transport>,
}

impl ProviderRegistry {
    pub fn new(transport: Arc<dyn Transport>) -> Self {
        Self { transport }
    }

    /// Production constructor: reqwest + rustls.
    pub fn with_reqwest() -> Result<Self, LlmError> {
        Ok(Self::new(Arc::new(ReqwestTransport::new()?)))
    }

    pub fn provider_for(&self, profile: ProviderProfile) -> Result<Box<dyn Provider>, LlmError> {
        match profile.wire_format {
            LlmWireFormat::OpenaiChat => Ok(Box::new(OpenAiChatProvider::new(
                self.transport.clone(),
                profile,
            ))),
            LlmWireFormat::AnthropicMessages => Ok(Box::new(AnthropicMessagesProvider::new(
                self.transport.clone(),
                profile,
            ))),
            LlmWireFormat::OpenaiResponses | LlmWireFormat::GeminiNative => Err(
                LlmError::unsupported_wire(wire_format_name(profile.wire_format)),
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use waw_contracts::llm::LlmAuthStrategy;

    #[test]
    fn supported_wires_build_and_unsupported_ones_keep_the_node_error() {
        struct NoopTransport;
        impl Transport for NoopTransport {
            fn send<'a>(
                &'a self,
                _request: crate::transport::HttpRequest,
                _cancel: crate::cancel::CancellationToken,
            ) -> crate::types::BoxFuture<'a, Result<crate::transport::HttpResponse, LlmError>>
            {
                Box::pin(async { Err(LlmError::transport("not used")) })
            }
        }

        let registry = ProviderRegistry::new(Arc::new(NoopTransport));
        let chat = ProviderProfile::new(
            "p",
            "n",
            "https://x",
            "m",
            LlmWireFormat::OpenaiChat,
            LlmAuthStrategy::Bearer,
        );
        assert_eq!(
            registry.provider_for(chat).unwrap().wire_format(),
            LlmWireFormat::OpenaiChat
        );

        let responses = ProviderProfile::new(
            "p",
            "n",
            "https://x",
            "m",
            LlmWireFormat::OpenaiResponses,
            LlmAuthStrategy::Bearer,
        );
        let err = match registry.provider_for(responses) {
            Ok(_) => panic!("expected an unsupported-wire error"),
            Err(err) => err,
        };
        assert_eq!(
            err.to_string(),
            "active provider wire format not supported: openai_responses"
        );
    }
}
