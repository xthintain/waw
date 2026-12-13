//! Frozen 121-entry tool catalogue, loaded once at startup.
//!
//! The definitions are the model-facing contract. This module never derives
//! definitions from the sidecar's 39-name execution surface; it parses the
//! frozen fixture exactly like `waw-contracts` tests do.

use std::path::Path;

use serde::Deserialize;
use thiserror::Error;
use waw_contracts::tools::{
    ToolCatalogEntry, ToolCatalogFixture, ToolCatalogRow, ToolDefinition, ToolInputSchema,
};

/// Parsed definitions plus their compact display rows.
#[derive(Debug, Clone)]
pub struct ToolCatalog {
    definitions: Vec<ToolDefinition>,
    entries: Vec<ToolCatalogEntry>,
}

/// Agent-service surface fixture. Unlike the 121-row TUI catalogue, this is the
/// exact registration-order array returned by Node's `GET /tools`.
#[derive(Debug, Clone, Deserialize)]
pub struct ToolSurfaceFixture {
    pub schema: String,
    pub count: u64,
    pub order: String,
    pub tools: Vec<ToolDefinition>,
}

/// Catalogue load/validation failures.
#[derive(Debug, Error)]
pub enum CatalogError {
    #[error("read tool catalogue {path}: {error}")]
    Read { path: String, error: String },
    #[error("parse tool catalogue: {0}")]
    Parse(String),
    #[error("tool catalogue count mismatch: header {header}, rows {rows}")]
    CountMismatch { header: u64, rows: usize },
    #[error("tool catalogue row {name} has an invalid inputSchema: {error}")]
    Schema { name: String, error: String },
}

impl ToolCatalog {
    /// Load and validate a fixture from disk.
    pub fn load(path: impl AsRef<Path>) -> Result<Self, CatalogError> {
        let path = path.as_ref();
        let raw = std::fs::read_to_string(path).map_err(|error| CatalogError::Read {
            path: path.display().to_string(),
            error: error.to_string(),
        })?;
        Self::from_json(&raw)
    }

    /// Load the exact Node `GET /tools` registration-order surface.
    pub fn load_surface(path: impl AsRef<Path>) -> Result<Self, CatalogError> {
        let path = path.as_ref();
        let raw = std::fs::read_to_string(path).map_err(|error| CatalogError::Read {
            path: path.display().to_string(),
            error: error.to_string(),
        })?;
        Self::from_surface_json(&raw)
    }

    /// Parse a `ToolSurfaceFixture` JSON string.
    pub fn from_surface_json(raw: &str) -> Result<Self, CatalogError> {
        let fixture: ToolSurfaceFixture =
            serde_json::from_str(raw).map_err(|error| CatalogError::Parse(error.to_string()))?;
        Self::from_surface_fixture(fixture)
    }

    /// Materialize an already parsed Node-shaped surface.
    pub fn from_surface_fixture(fixture: ToolSurfaceFixture) -> Result<Self, CatalogError> {
        if fixture.count != fixture.tools.len() as u64 {
            return Err(CatalogError::CountMismatch {
                header: fixture.count,
                rows: fixture.tools.len(),
            });
        }
        Ok(Self::from_definitions(fixture.tools))
    }

    /// Parse a fixture JSON string.
    pub fn from_json(raw: &str) -> Result<Self, CatalogError> {
        let fixture: ToolCatalogFixture =
            serde_json::from_str(raw).map_err(|error| CatalogError::Parse(error.to_string()))?;
        Self::from_fixture(fixture)
    }

    /// Validate and materialize a parsed fixture.
    pub fn from_fixture(fixture: ToolCatalogFixture) -> Result<Self, CatalogError> {
        if fixture.count != fixture.tools.len() as u64 {
            return Err(CatalogError::CountMismatch {
                header: fixture.count,
                rows: fixture.tools.len(),
            });
        }
        let mut definitions = Vec::with_capacity(fixture.tools.len());
        let mut entries = Vec::with_capacity(fixture.tools.len());
        for row in &fixture.tools {
            definitions.push(definition_from_row(row)?);
            entries.push(entry_from_row(row));
        }
        Ok(Self {
            definitions,
            entries,
        })
    }

    fn from_definitions(definitions: Vec<ToolDefinition>) -> Self {
        let entries = definitions
            .iter()
            .map(|definition| ToolCatalogEntry {
                name: definition.name.clone(),
                display_name: display_name(&definition.name),
                category: definition.category.clone(),
                description: definition.description.clone(),
                source: definition.source,
            })
            .collect();
        Self {
            definitions,
            entries,
        }
    }

    /// Full definitions returned by `GET /tools`.
    pub fn definitions(&self) -> &[ToolDefinition] {
        &self.definitions
    }

    /// Compact rows returned by `GET /tools/catalog`.
    pub fn entries(&self) -> &[ToolCatalogEntry] {
        &self.entries
    }

    /// Number of frozen definitions.
    pub fn len(&self) -> usize {
        self.definitions.len()
    }

    /// Whether the catalogue is empty (it never is in production).
    pub fn is_empty(&self) -> bool {
        self.definitions.is_empty()
    }
}

fn definition_from_row(row: &ToolCatalogRow) -> Result<ToolDefinition, CatalogError> {
    let input_schema: ToolInputSchema =
        serde_json::from_value::<ToolInputSchema>(row.input_schema.clone()).map_err(|error| {
            CatalogError::Schema {
                name: row.name.clone(),
                error: error.to_string(),
            }
        })?;
    Ok(ToolDefinition {
        name: row.name.clone(),
        description: row.description.clone(),
        input_schema,
        source: row.source,
        plugin_id: None,
        plugin_name: None,
        category: row.category.clone(),
        usage: row.usage.clone(),
        scope: row.scope,
        remote_handler: None,
    })
}

fn entry_from_row(row: &ToolCatalogRow) -> ToolCatalogEntry {
    ToolCatalogEntry {
        name: row.name.clone(),
        display_name: display_name(&row.name),
        category: row.category.clone(),
        description: row.description.clone(),
        source: row.source,
    }
}

/// `cmd::xxx` loses the `cmd::` prefix; everything else is unchanged.
pub fn display_name(name: &str) -> String {
    name.strip_prefix("cmd::").unwrap_or(name).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use waw_contracts::ToolSource;

    fn fixture() -> ToolCatalogFixture {
        ToolCatalogFixture {
            schema: "waw-tool-catalog/1".to_owned(),
            count: 2,
            order: "name-asc-code-unit".to_owned(),
            tools: vec![
                ToolCatalogRow {
                    name: "cmd::design".to_owned(),
                    description: Some("Design".to_owned()),
                    usage: Some("cmd::design".to_owned()),
                    input_schema: serde_json::json!({
                        "type": "object",
                        "properties": {"prompt": {"type": "string"}}
                    }),
                    source: Some(ToolSource::Builtin),
                    scope: None,
                    category: Some("design".to_owned()),
                },
                ToolCatalogRow {
                    name: "fs::read_file".to_owned(),
                    description: None,
                    usage: None,
                    input_schema: serde_json::json!({"type": "object"}),
                    source: None,
                    scope: None,
                    category: None,
                },
            ],
        }
    }

    #[test]
    fn definitions_keep_schema_and_display_names_are_trimmed() {
        let catalog = ToolCatalog::from_fixture(fixture()).expect("catalog");
        assert_eq!(catalog.len(), 2);
        assert_eq!(catalog.definitions()[0].name, "cmd::design");
        assert_eq!(catalog.entries()[0].display_name, "design");
        assert_eq!(catalog.entries()[1].display_name, "fs::read_file");
    }

    #[test]
    fn count_mismatch_is_rejected() {
        let mut fixture = fixture();
        fixture.count = 3;
        let error = ToolCatalog::from_fixture(fixture).expect_err("count mismatch");
        assert!(error.to_string().contains("count mismatch"));
    }

    #[test]
    fn invalid_schema_is_rejected() {
        let mut fixture = fixture();
        fixture.tools[0].input_schema = serde_json::json!({"type": "array"});
        let error = ToolCatalog::from_fixture(fixture).expect_err("bad schema");
        assert!(error.to_string().contains("invalid inputSchema"));
    }
}
