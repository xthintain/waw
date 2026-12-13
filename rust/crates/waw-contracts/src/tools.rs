//! Tool definitions, catalog rows, and call results.
//!
//! Mirrors `packages/shared-types/src/tools.ts`. The frozen 121-entry catalogue
//! fixture (`docx/fixtures/contracts/tool-catalog.json`) is parsed into
//! [`ToolCatalogFixture`]; its rows deliberately keep `inputSchema` as raw JSON
//! so the fixture round-trips byte-for-byte and omitted schema keys are not
//! silently normalized.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Where a tool came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolSource {
    Builtin,
    Mcp,
    Skill,
    Plugin,
}

/// Which machine a tool's effects belong on (default `host`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolScope {
    Host,
    Workspace,
}

/// The TS `inputSchema.type` literal is `'object'`; keep it closed here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolSchemaType {
    Object,
}

/// JSON Schema subset the model sees for one tool.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolInputSchema {
    #[serde(rename = "type")]
    pub schema_type: ToolSchemaType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub properties: Option<Map<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required: Option<Vec<String>>,
    /// Present on some in-process definitions; tolerated for forward compat.
    #[serde(
        rename = "additionalProperties",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub additional_properties: Option<bool>,
}

/// MCP-shaped tool definition (registry and OpenAI tool schema source).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDefinition {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub input_schema: ToolInputSchema,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<ToolSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<ToolScope>,
    /// TS literal `true`; declared optional so absence stays absence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_handler: Option<bool>,
}

/// Display entry for `GET /tools/catalog`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCatalogEntry {
    pub name: String,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<ToolSource>,
}

/// One content block of a tool result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToolContent {
    Text { text: String },
    Json { json: Value },
}

/// Post-tool hook outcome shown on the tool card.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolHookStatus {
    Pass,
    Fail,
    Skip,
}

/// One built-in post-tool hook report (`inject` controls model context).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolHookReport {
    pub plugin_id: String,
    pub name: String,
    pub status: ToolHookStatus,
    pub inject: bool,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Result returned by any tool call (built-in, MCP, or sidecar).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallToolResult {
    pub content: Vec<ToolContent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hooks: Option<Vec<ToolHookReport>>,
}

/// One row of the frozen catalogue fixture.
///
/// All seven fields are always emitted (absent values are JSON `null`), which is
/// what makes the fixture a stable, diffable contract.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCatalogRow {
    pub name: String,
    pub description: Option<String>,
    pub usage: Option<String>,
    pub input_schema: Value,
    pub source: Option<ToolSource>,
    pub scope: Option<ToolScope>,
    pub category: Option<String>,
}

/// Canonical-order full tool catalogue (`docx/fixtures/contracts/tool-catalog.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCatalogFixture {
    pub schema: String,
    pub count: u64,
    /// Documented ordering rule, e.g. `name-asc-code-unit`.
    pub order: String,
    pub tools: Vec<ToolCatalogRow>,
}
