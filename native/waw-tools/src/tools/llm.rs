//! `llm::list_models`: the LLM Hub catalogue, exactly as the model already sees it.
//!
//! The catalogue lives in the host's config layer; this module only projects the
//! rows the host hands over and never reads keys. Field order matters because a
//! tool result is model-visible text, so it is kept in the TS handler's order.

use serde_json::{json, Value};

use super::result::ToolResult;

pub fn list_models(args: &Value, _workspace: &std::path::Path) -> ToolResult {
    let Some(input) = args.as_object() else {
        return ToolResult::error("llm::list_models: arguments must be an object");
    };
    let Some(models) = input.get("__models").and_then(Value::as_array) else {
        return ToolResult::error("llm::list_models: host did not provide the model catalogue");
    };
    let rows: Vec<Value> = models
        .iter()
        .filter_map(|model| {
            let row = model.as_object()?;
            Some(json!({
                "id": row.get("id").cloned().unwrap_or(Value::Null),
                "modelId": row.get("modelId").cloned().unwrap_or(Value::Null),
                "label": null,
                "providerId": "tui",
                "providerName": row.get("provider").cloned().unwrap_or(Value::Null),
                "active": row.get("active").cloned().unwrap_or(Value::Bool(false)),
            }))
        })
        .collect();
    let active = input.get("__activeModelId").cloned().unwrap_or(Value::Null);
    ToolResult::json(&json!({
        "activeModelId": active,
        "count": rows.len(),
        "models": rows,
    }))
}
