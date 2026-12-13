//! `waw-agent::Llm` adapter backed by the LLM Hub tables and `waw-llm`.
//!
//! The adapter resolves the selected Hub model (or the active one), builds the
//! same `ProviderProfile` Node's `LlmHubService.getActiveProfile()` returns,
//! and translates `waw-llm` stream items to the core's item vocabulary.
//!
//! Provider credentials are read only here and never formatted into an error
//! or log line.

use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use futures_util::Stream;
use serde_json::Value;
use waw_agent::{
    BoxFuture, Cancellation, Llm, LlmError, LlmEventStream, LlmRequest, LlmStreamItem,
};
use waw_contracts::llm::{LlmAuthStrategy, LlmWireFormat};
use waw_db::repos::llm_hub::{LlmHubRepository, LlmModelRow, LlmProviderRow};
use waw_db::DbError;
use waw_llm::{
    CancellationToken, LlmError as WireError, LlmStream, OpenAiTool, ProviderProfile,
    ProviderRegistry, StreamItem,
};

/// Production `Llm` implementation.
#[derive(Clone)]
pub struct HubLlm {
    hub: LlmHubRepository,
    registry: Arc<ProviderRegistry>,
}

impl HubLlm {
    pub fn new(hub: LlmHubRepository, registry: Arc<ProviderRegistry>) -> Self {
        Self { hub, registry }
    }

    async fn selected_model(
        &self,
        requested: Option<&str>,
    ) -> Result<(LlmModelRow, LlmProviderRow), LlmError> {
        let model_id = match requested {
            Some(id) => id.to_owned(),
            None => self
                .hub
                .settings()
                .await
                .map_err(db_error)?
                .active_model_id
                .ok_or_else(|| LlmError::permanent("no active model configured"))?,
        };
        let model = self
            .hub
            .find_model(&model_id)
            .await
            .map_err(db_error)?
            .ok_or_else(|| LlmError::permanent(format!("llm model not found: {model_id}")))?;
        let provider = self
            .hub
            .find_provider(&model.provider_id)
            .await
            .map_err(db_error)?
            .ok_or_else(|| {
                LlmError::permanent(format!("llm provider not found: {}", model.provider_id))
            })?;
        Ok((model, provider))
    }
}

fn db_error(error: DbError) -> LlmError {
    LlmError::permanent(format!("llm hub lookup failed: {error}"))
}

fn wire_format(name: &str) -> Result<LlmWireFormat, LlmError> {
    serde_json::from_value(Value::String(name.to_owned())).map_err(|_| {
        LlmError::permanent(format!("active provider wire format not supported: {name}"))
    })
}

fn auth_strategy(name: &str) -> Result<LlmAuthStrategy, LlmError> {
    serde_json::from_value(Value::String(name.to_owned()))
        .map_err(|_| LlmError::permanent(format!("llm auth strategy not supported: {name}")))
}

fn provider_profile(
    model: &LlmModelRow,
    provider: &LlmProviderRow,
) -> Result<ProviderProfile, LlmError> {
    let mut profile = ProviderProfile::new(
        provider.id.clone(),
        provider.name.clone(),
        provider.base_url.clone(),
        model.model_id.clone(),
        wire_format(&provider.wire_format)?,
        auth_strategy(&provider.auth_strategy)?,
    )
    .with_temperature(provider.temperature)
    .with_reasoning_dialect(model.reasoning_dialect.clone());
    if let Some(preset_id) = &provider.preset_id {
        profile = profile.with_preset(preset_id.clone());
    }
    if let Some(api_key) = &provider.api_key {
        profile = profile.with_api_key(api_key.clone());
    }
    Ok(profile)
}

fn llm_request(
    request: LlmRequest,
    cancel: CancellationToken,
) -> Result<waw_llm::LlmRequest, LlmError> {
    let tools = request
        .tools
        .iter()
        .map(|tool| {
            let parameters = serde_json::to_value(&tool.input_schema).map_err(|error| {
                LlmError::permanent(format!("tool schema is not JSON: {error}"))
            })?;
            Ok(OpenAiTool::new(tool.name.clone(), parameters)
                .with_description(tool.description.clone().unwrap_or_default()))
        })
        .collect::<Result<Vec<_>, LlmError>>()?;
    Ok(waw_llm::LlmRequest {
        messages: request.messages,
        tools,
        tool_choice: None,
        reasoning_effort: request.reasoning_effort,
        system_prompt: request.system_prompt,
        stream_content: true,
        repair_truncated_tool_args: None,
        timeouts: waw_llm::Timeouts::default(),
        cancel,
    })
}

impl Llm for HubLlm {
    fn stream(
        &self,
        request: LlmRequest,
        cancel: Cancellation,
    ) -> BoxFuture<'static, Result<LlmEventStream, LlmError>> {
        let this = self.clone();
        Box::pin(async move {
            let (model, provider) = this.selected_model(request.model.as_deref()).await?;
            let profile = provider_profile(&model, &provider)?;
            let provider = this
                .registry
                .provider_for(profile)
                .map_err(|error| LlmError {
                    message: error.to_string(),
                    retryable: error.is_retryable(),
                })?;
            let token = CancellationToken::new();
            if cancel.is_cancelled() {
                token.cancel();
            }
            let request = llm_request(request, token.clone())?;
            let stream = provider.stream(request).await.map_err(map_wire_error)?;
            Ok(Box::pin(BridgedStream {
                inner: translate_stream(stream, cancel.clone()),
                _bridge: CancelBridge::new(cancel, token),
            }) as LlmEventStream)
        })
    }
}

fn map_wire_error(error: WireError) -> LlmError {
    LlmError {
        message: error.to_string(),
        retryable: error.is_retryable(),
    }
}

fn translate_stream(mut stream: LlmStream, cancel: Cancellation) -> LlmEventStream {
    Box::pin(async_stream::stream! {
        use futures_util::StreamExt;
        while let Some(item) = stream.next().await {
            if cancel.is_cancelled() {
                break;
            }
            match item {
                Ok(StreamItem::Text { text }) => yield Ok(LlmStreamItem::Text(text)),
                Ok(StreamItem::Thinking { text }) => yield Ok(LlmStreamItem::Thinking(text)),
                Ok(StreamItem::ToolCall { tool, args, call_id }) => {
                    yield Ok(LlmStreamItem::ToolCall { tool, call_id, args });
                }
                Ok(StreamItem::Usage { .. }) => {}
                Ok(StreamItem::Finish(finish)) => {
                    yield Ok(LlmStreamItem::Finish {
                        stop_reason: finish.stop_reason,
                        end: Some(finish.end.as_str().to_owned()),
                    });
                }
                Err(error) => yield Err(map_wire_error(error)),
            }
        }
    })
}

struct BridgedStream {
    inner: LlmEventStream,
    _bridge: CancelBridge,
}

impl Stream for BridgedStream {
    type Item = Result<LlmStreamItem, LlmError>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.inner.as_mut().poll_next(cx)
    }
}

struct CancelBridge {
    handle: Option<tokio::task::JoinHandle<()>>,
}

impl CancelBridge {
    fn new(cancel: Cancellation, token: CancellationToken) -> Self {
        if cancel.is_cancelled() {
            token.cancel();
            return Self { handle: None };
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return Self { handle: None };
        };
        let handle = handle.spawn(async move {
            loop {
                if cancel.is_cancelled() {
                    token.cancel();
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(25)).await;
            }
        });
        Self {
            handle: Some(handle),
        }
    }
}

impl Drop for CancelBridge {
    fn drop(&mut self) {
        if let Some(handle) = &self.handle {
            handle.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use waw_contracts::llm::{LlmMessage, LlmUserContent};

    #[test]
    fn profile_uses_the_upstream_model_name_and_redacted_key() {
        let now = chrono::NaiveDateTime::default();
        let model = LlmModelRow {
            id: "hub-1".into(),
            provider_id: "p-1".into(),
            model_id: "upstream-model".into(),
            label: None,
            enabled: true,
            capabilities: None,
            context_tokens: 128_000,
            compress_threshold_tokens: 600,
            max_output_tokens: 4096,
            reasoning_enabled: false,
            reasoning_dialect: "openai".into(),
            supported_reasoning_efforts: Vec::new(),
            default_reasoning_effort: "off".into(),
            reasoning_effort_map: None,
            created_at: now,
            updated_at: now,
        };
        let provider = LlmProviderRow {
            id: "p-1".into(),
            name: "provider".into(),
            preset_id: None,
            base_url: "http://127.0.0.1:9/v1".into(),
            api_key: Some("not-printed".into()),
            wire_format: "openai_chat".into(),
            auth_strategy: "bearer".into(),
            temperature: 0.2,
            website_url: None,
            category: None,
            dsml_compat: false,
            created_at: now,
            updated_at: now,
        };
        let profile = provider_profile(&model, &provider).expect("profile");
        assert_eq!(profile.model, "upstream-model");
        assert_eq!(profile.base_url, "http://127.0.0.1:9/v1");
        assert_eq!(profile.temperature, 0.2);
        assert!(!format!("{profile:?}").contains("not-printed"));
    }

    #[test]
    fn request_keeps_messages_and_tool_schemas() {
        let request = LlmRequest {
            request_id: "r1".into(),
            session_id: "s1".into(),
            user_id: "u1".into(),
            model: None,
            reasoning_effort: None,
            messages: vec![LlmMessage::User {
                content: LlmUserContent::Text("hi".into()),
            }],
            tools: vec![waw_contracts::tools::ToolDefinition {
                name: "misc::echo".into(),
                description: Some("echo".into()),
                input_schema: serde_json::from_value(json!({"type": "object"})).expect("schema"),
                source: None,
                plugin_id: None,
                plugin_name: None,
                category: None,
                usage: None,
                scope: None,
                remote_handler: None,
            }],
            system_prompt: Some("system".into()),
        };
        let token = CancellationToken::new();
        let wire = llm_request(request, token).expect("request");
        assert_eq!(wire.messages.len(), 1);
        assert_eq!(wire.tools[0].name, "misc::echo");
        assert_eq!(wire.system_prompt.as_deref(), Some("system"));
        assert!(wire.stream_content);
    }
}
