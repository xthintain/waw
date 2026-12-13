//! Freeze tests for `docx/fixtures/contracts/tool-catalog.json`.
//!
//! SPEC.md §A4: the full 121-entry definitions must stay pinned, while
//! `tui/test/fixtures/tool-catalog.snapshot.json` (name + digest) keeps passing
//! untouched. This test proves the full fixture is complete, canonically
//! ordered, and names the same tools as the snapshot.

use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;
use waw_contracts::{ToolCatalogFixture, ToolScope, ToolSource};

#[derive(Debug, Deserialize)]
struct Snapshot {
    count: u64,
    tools: Vec<SnapshotTool>,
}

#[derive(Debug, Deserialize)]
struct SnapshotTool {
    name: String,
}

fn repo_root() -> PathBuf {
    // rust/crates/waw-contracts → repo root
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn read_json(relative: &str) -> Value {
    let path = repo_root().join(relative);
    let text = fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()));
    serde_json::from_str(&text)
        .unwrap_or_else(|error| panic!("{} is not valid JSON: {error}", path.display()))
}

fn catalog() -> ToolCatalogFixture {
    serde_json::from_value(read_json("docx/fixtures/contracts/tool-catalog.json"))
        .expect("tool-catalog.json does not match ToolCatalogFixture")
}

#[test]
fn fixture_has_121_unique_canonically_ordered_definitions() {
    let fixture = catalog();
    assert_eq!(fixture.schema, "waw-tool-catalog-full/1");
    assert_eq!(fixture.count, 121);
    assert_eq!(fixture.tools.len(), 121);
    assert_eq!(fixture.order, "name-asc-code-unit");

    let names: Vec<&str> = fixture.tools.iter().map(|row| row.name.as_str()).collect();
    let mut sorted = names.clone();
    sorted.sort_unstable();
    assert_eq!(names, sorted, "tools must be sorted by code-unit name");

    let unique: BTreeSet<&str> = names.iter().copied().collect();
    assert_eq!(unique.len(), names.len(), "tool names must be unique");
}

#[test]
fn fixture_names_match_the_tui_snapshot() {
    let fixture = catalog();
    let snapshot: Snapshot =
        serde_json::from_value(read_json("tui/test/fixtures/tool-catalog.snapshot.json"))
            .expect("snapshot fixture does not match");

    assert_eq!(snapshot.count, fixture.count);
    let fixture_names: Vec<&str> = fixture.tools.iter().map(|row| row.name.as_str()).collect();
    let snapshot_names: Vec<&str> = snapshot.tools.iter().map(|row| row.name.as_str()).collect();
    // The snapshot is sorted the same way; equality also freezes the order.
    assert_eq!(fixture_names, snapshot_names);
}

#[test]
fn every_definition_carries_the_frozen_fields() {
    let fixture = catalog();
    let mut scope_none = 0_u64;
    for row in &fixture.tools {
        assert!(!row.name.is_empty(), "empty tool name");
        assert!(
            row.description
                .as_deref()
                .is_some_and(|text| !text.is_empty()),
            "{}: missing description",
            row.name
        );
        assert!(
            row.usage.as_deref().is_some_and(|text| !text.is_empty()),
            "{}: missing usage",
            row.name
        );
        assert_eq!(
            row.source,
            Some(ToolSource::Builtin),
            "{}: Batch 1 catalogue is builtin-only",
            row.name
        );
        assert_eq!(
            row.input_schema.get("type").and_then(Value::as_str),
            Some("object"),
            "{}: inputSchema.type must be object",
            row.name
        );
        assert!(
            matches!(
                row.scope,
                None | Some(ToolScope::Host) | Some(ToolScope::Workspace)
            ),
            "{}: unexpected scope {:?}",
            row.name,
            row.scope
        );
        if row.scope.is_none() {
            scope_none += 1;
        }
    }
    // 30 workspace + 6 host + 85 unscoped (defaults to host at execution time).
    assert_eq!(scope_none, 85);
}

#[test]
fn category_less_tools_are_the_two_discovery_tools() {
    let fixture = catalog();
    let mut without_category: Vec<&str> = fixture
        .tools
        .iter()
        .filter(|row| row.category.is_none())
        .map(|row| row.name.as_str())
        .collect();
    without_category.sort_unstable();
    assert_eq!(without_category, ["tool::load", "tool::search"]);
    assert!(fixture.tools.iter().any(|row| row.name == "shell::exec"));
    assert!(fixture
        .tools
        .iter()
        .any(|row| row.name == "bdy::ls" && row.category.as_deref() == Some("bdy")));
}

#[test]
fn fixture_roundtrips_without_normalization() {
    let original = read_json("docx/fixtures/contracts/tool-catalog.json");
    let fixture: ToolCatalogFixture = serde_json::from_value(original.clone()).unwrap();
    let emitted = serde_json::to_value(&fixture).unwrap();
    // Rows always emit all seven fields (null for absent optionals), so the
    // fixture survives a parse → serialize pass unchanged.
    assert_eq!(emitted, original);
}
