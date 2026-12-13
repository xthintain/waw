//! ComfyUI `INPUT_TYPES` / `RETURN_TYPES` schema types.
//!
//! Mirrors `services/agent-service/src/workflow/nodes/comfy-schema.ts`.
//! Definitions are authored in Rust; [`object_info_entry`] reproduces the
//! ComfyUI `/object_info` shape field for field (always two-element input
//! specs, hidden inputs excluded, `out_N` fallback names, empty arrays for
//! absent aliases/tooltips).

use std::fmt;

use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Map, Value};

/// Slot data type used for link compatibility checks (TS `IoType`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum IoType {
    /// Text.
    #[serde(rename = "STRING")]
    String,
    /// Integer.
    #[serde(rename = "INT")]
    Int,
    /// Floating point.
    #[serde(rename = "FLOAT")]
    Float,
    /// Boolean.
    #[serde(rename = "BOOLEAN")]
    Boolean,
    /// Arbitrary JSON.
    #[serde(rename = "JSON")]
    Json,
    /// Matches every other type.
    #[serde(rename = "ANY")]
    Any,
    /// Final assistant reply from an Agent node.
    #[serde(rename = "AGENT_REPLY")]
    AgentReply,
    /// Structured tool result object.
    #[serde(rename = "TOOL_RESULT")]
    ToolResult,
}

impl IoType {
    /// Uppercase wire spelling.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::String => "STRING",
            Self::Int => "INT",
            Self::Float => "FLOAT",
            Self::Boolean => "BOOLEAN",
            Self::Json => "JSON",
            Self::Any => "ANY",
            Self::AgentReply => "AGENT_REPLY",
            Self::ToolResult => "TOOL_RESULT",
        }
    }
}

impl fmt::Display for IoType {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Extra ComfyUI input metadata (TS `InputExtra`).
///
/// Unknown extras are ignored on deserialization; only the fields the Node
/// definitions use (and object_info exposes) are modeled.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct InputExtra {
    /// Literal default value; an explicit JSON `null` default is preserved.
    #[serde(rename = "default", default, skip_serializing_if = "Option::is_none")]
    pub default_value: Option<Value>,
    /// Multiline text widget.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multiline: Option<bool>,
    /// Numeric minimum.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    /// Numeric maximum.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    /// Numeric step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
    /// Hover help.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tooltip: Option<String>,
    /// Combo-box options.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<String>>,
}

impl InputExtra {
    /// Extra with only a literal default.
    pub fn with_default(value: impl Into<Value>) -> Self {
        Self {
            default_value: Some(value.into()),
            ..Self::default()
        }
    }

    /// Set the multiline flag.
    pub fn multiline(mut self, multiline: bool) -> Self {
        self.multiline = Some(multiline);
        self
    }

    /// Set the tooltip text.
    pub fn with_tooltip(mut self, tooltip: impl Into<String>) -> Self {
        self.tooltip = Some(tooltip.into());
        self
    }

    /// Set combo-box options.
    pub fn with_options<I, S>(mut self, options: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.options = Some(options.into_iter().map(Into::into).collect());
        self
    }
}

/// One input declaration: `(TYPE, {extras})` or just `TYPE` in ComfyUI.
#[derive(Clone, Debug, PartialEq)]
pub struct InputSpec {
    /// Declared slot type.
    pub ty: IoType,
    /// Extra widget metadata; empty for the bare form.
    pub extra: InputExtra,
}

impl InputSpec {
    /// Bare type with no extras.
    pub fn new(ty: IoType) -> Self {
        Self {
            ty,
            extra: InputExtra::default(),
        }
    }

    /// Type with explicit extras.
    pub fn with_extra(ty: IoType, extra: InputExtra) -> Self {
        Self { ty, extra }
    }
}

impl From<IoType> for InputSpec {
    fn from(ty: IoType) -> Self {
        Self::new(ty)
    }
}

impl Serialize for InputSpec {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        use serde::ser::SerializeTuple;
        let mut tuple = serializer.serialize_tuple(2)?;
        tuple.serialize_element(&self.ty)?;
        tuple.serialize_element(&self.extra)?;
        tuple.end()
    }
}

impl<'de> Deserialize<'de> for InputSpec {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = Value::deserialize(deserializer)?;
        match value {
            Value::String(_) => {
                let ty = serde_json::from_value(value).map_err(serde::de::Error::custom)?;
                Ok(Self::new(ty))
            }
            Value::Array(items) => {
                if items.is_empty() || items.len() > 2 {
                    return Err(serde::de::Error::custom(format!(
                        "input spec array must have one or two elements, got {}",
                        items.len()
                    )));
                }
                let mut items = items.into_iter();
                let ty_value = items.next().expect("length checked above");
                let ty = serde_json::from_value(ty_value).map_err(serde::de::Error::custom)?;
                let extra = match items.next() {
                    Some(extra) => {
                        serde_json::from_value(extra).map_err(serde::de::Error::custom)?
                    }
                    None => InputExtra::default(),
                };
                Ok(Self { ty, extra })
            }
            other => Err(serde::de::Error::custom(format!(
                "input spec must be a type string or [type, extras], got {other}"
            ))),
        }
    }
}

/// Ordered `required` / `optional` / `hidden` input blocks.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct NodeInputTypes {
    /// Inputs the caller must supply (literal or link).
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub required: IndexMap<String, InputSpec>,
    /// Inputs with defaults that may be omitted.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub optional: IndexMap<String, InputSpec>,
    /// Host-injected inputs; validated but never exposed in object_info.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub hidden: IndexMap<String, InputSpec>,
}

/// Which declaration block an input belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InputCategory {
    /// Required block.
    Required,
    /// Optional block.
    Optional,
    /// Hidden block.
    Hidden,
}

/// A flattened input entry in declaration order.
#[derive(Clone, Copy, Debug)]
pub struct InputEntry<'a> {
    /// Input name.
    pub name: &'a str,
    /// Declaration block.
    pub category: InputCategory,
    /// Slot type.
    pub ty: IoType,
    /// Extra widget metadata.
    pub extra: &'a InputExtra,
}

/// A registered node kind's ComfyUI definition.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct WorkflowNodeDefinition {
    /// `class_type` wire key.
    pub class_type: String,
    /// Human-readable name.
    pub display_name: String,
    /// Palette category.
    pub category: String,
    /// Palette description.
    pub description: String,
    /// Extra search keywords.
    pub search_aliases: Vec<String>,
    /// ComfyUI input blocks.
    pub input_types: NodeInputTypes,
    /// Output slot types, in slot order.
    pub return_types: Vec<IoType>,
    /// Output slot names; empty means `out_N` fallbacks.
    pub return_names: Vec<String>,
    /// Per-output hover help.
    pub output_tooltips: Vec<String>,
}

impl WorkflowNodeDefinition {
    /// Start a definition with its identity fields.
    pub fn new(
        class_type: impl Into<String>,
        display_name: impl Into<String>,
        category: impl Into<String>,
        description: impl Into<String>,
    ) -> Self {
        Self {
            class_type: class_type.into(),
            display_name: display_name.into(),
            category: category.into(),
            description: description.into(),
            search_aliases: Vec::new(),
            input_types: NodeInputTypes::default(),
            return_types: Vec::new(),
            return_names: Vec::new(),
            output_tooltips: Vec::new(),
        }
    }

    /// Add a required input.
    pub fn required(mut self, name: impl Into<String>, spec: impl Into<InputSpec>) -> Self {
        self.input_types.required.insert(name.into(), spec.into());
        self
    }

    /// Add an optional input.
    pub fn optional(mut self, name: impl Into<String>, spec: impl Into<InputSpec>) -> Self {
        self.input_types.optional.insert(name.into(), spec.into());
        self
    }

    /// Add a hidden input.
    pub fn hidden(mut self, name: impl Into<String>, spec: impl Into<InputSpec>) -> Self {
        self.input_types.hidden.insert(name.into(), spec.into());
        self
    }

    /// Set the output slot types.
    pub fn returns(mut self, types: impl IntoIterator<Item = IoType>) -> Self {
        self.return_types = types.into_iter().collect();
        self
    }

    /// Set the output slot names.
    pub fn return_names<I, S>(mut self, names: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.return_names = names.into_iter().map(Into::into).collect();
        self
    }

    /// Set per-output tooltips.
    pub fn output_tooltips<I, S>(mut self, tooltips: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.output_tooltips = tooltips.into_iter().map(Into::into).collect();
        self
    }

    /// Set search aliases.
    pub fn search_aliases<I, S>(mut self, aliases: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.search_aliases = aliases.into_iter().map(Into::into).collect();
        self
    }

    /// ComfyUI `/object_info` entry for this definition.
    pub fn object_info_entry(&self) -> Value {
        object_info_entry(self)
    }
}

/// Flatten a definition's inputs in `required → optional → hidden` order.
pub fn list_input_entries(definition: &WorkflowNodeDefinition) -> Vec<InputEntry<'_>> {
    let blocks = [
        (InputCategory::Required, &definition.input_types.required),
        (InputCategory::Optional, &definition.input_types.optional),
        (InputCategory::Hidden, &definition.input_types.hidden),
    ];
    let mut entries = Vec::new();
    for (category, block) in blocks {
        for (name, spec) in block {
            entries.push(InputEntry {
                name: name.as_str(),
                category,
                ty: spec.ty,
                extra: &spec.extra,
            });
        }
    }
    entries
}

/// Whether an upstream output can feed a downstream input.
///
/// `ANY` on either side matches, equal types match, and the two agent-ish
/// types are usable as `STRING` / `JSON` (TS `typesCompatible`).
pub fn types_compatible(from: IoType, to: IoType) -> bool {
    if from == IoType::Any || to == IoType::Any {
        return true;
    }
    if from == to {
        return true;
    }
    if to == IoType::String && matches!(from, IoType::AgentReply | IoType::ToolResult) {
        return true;
    }
    if to == IoType::Json && matches!(from, IoType::ToolResult | IoType::AgentReply) {
        return true;
    }
    false
}

/// Build the ComfyUI `/object_info` entry for one definition.
pub fn object_info_entry(definition: &WorkflowNodeDefinition) -> Value {
    let mut required = Map::new();
    let mut optional = Map::new();
    for entry in list_input_entries(definition) {
        let payload = json!([entry.ty, entry.extra]);
        match entry.category {
            InputCategory::Required => {
                required.insert(entry.name.to_owned(), payload);
            }
            InputCategory::Optional => {
                optional.insert(entry.name.to_owned(), payload);
            }
            InputCategory::Hidden => {}
        }
    }

    let output: Vec<&str> = definition
        .return_types
        .iter()
        .map(|ty| ty.as_str())
        .collect();
    let output_name: Vec<String> = if definition.return_names.is_empty() {
        (0..definition.return_types.len())
            .map(|index| format!("out_{index}"))
            .collect()
    } else {
        definition.return_names.clone()
    };

    let mut entry = Map::new();
    entry.insert(
        "class_type".to_owned(),
        Value::String(definition.class_type.clone()),
    );
    entry.insert(
        "display_name".to_owned(),
        Value::String(definition.display_name.clone()),
    );
    entry.insert(
        "category".to_owned(),
        Value::String(definition.category.clone()),
    );
    entry.insert(
        "description".to_owned(),
        Value::String(definition.description.clone()),
    );
    entry.insert(
        "search_aliases".to_owned(),
        json!(definition.search_aliases),
    );
    entry.insert(
        "input".to_owned(),
        json!({ "required": required, "optional": optional }),
    );
    entry.insert("output".to_owned(), json!(output));
    entry.insert("output_name".to_owned(), json!(output_name));
    entry.insert(
        "output_tooltips".to_owned(),
        json!(definition.output_tooltips),
    );
    Value::Object(entry)
}
