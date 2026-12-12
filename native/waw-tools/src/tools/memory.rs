//! `mem::*`: the local JSONL knowledge graph.
//!
//! Storage is deliberately line-for-line compatible with
//! `tui/src/plugins/memory/tools.ts`: entities before relations, one compact
//! JSON object per line, no trailing newline, case-insensitive substring search,
//! and the legacy single-object `memory.json` import. The tool definitions stay
//! in TS; this module only executes.

use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::fs::io_error;
use super::result::{arg_string, js_string, ToolResult};

#[derive(Clone, Debug, Serialize)]
struct Entity {
    name: String,
    #[serde(rename = "entityType")]
    entity_type: String,
    observations: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
struct Relation {
    from: String,
    to: String,
    #[serde(rename = "relationType")]
    relation_type: String,
}

#[derive(Clone, Debug, Default)]
struct Graph {
    entities: Vec<Entity>,
    relations: Vec<Relation>,
}

fn string_or_empty(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value),
    }
}

fn string_list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items.iter().map(js_string).collect(),
        _ => Vec::new(),
    }
}

fn is_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => value.as_f64().map(|v| v != 0.0).unwrap_or(false),
        Value::String(value) => !value.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn graph_path(config_dir: &Path) -> PathBuf {
    config_dir.join("memory.jsonl")
}

fn legacy_path(config_dir: &Path) -> PathBuf {
    config_dir.join("memory.json")
}

fn parse_entity(value: &Value) -> Entity {
    Entity {
        name: string_or_empty(value.get("name")),
        entity_type: string_or_empty(value.get("entityType")),
        observations: string_list(value.get("observations")),
    }
}

fn parse_relation(value: &Value) -> Relation {
    Relation {
        from: string_or_empty(value.get("from")),
        to: string_or_empty(value.get("to")),
        relation_type: string_or_empty(value.get("relationType")),
    }
}

fn load_jsonl(config_dir: &Path) -> Result<Graph, String> {
    let path = graph_path(config_dir);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return load_legacy(config_dir),
        Err(err) => return Err(io_error("open", &path, &err)),
    };
    let raw = String::from_utf8_lossy(&bytes);
    let mut graph = Graph::default();
    for line in raw.split('\n') {
        let item = line.trim();
        if item.is_empty() {
            continue;
        }
        let Ok(parsed) = serde_json::from_str::<Value>(item) else {
            continue;
        };
        match parsed.get("type").and_then(Value::as_str) {
            Some("entity") => graph.entities.push(parse_entity(&parsed)),
            Some("relation") => graph.relations.push(parse_relation(&parsed)),
            _ => {}
        }
    }
    Ok(graph)
}

fn load_legacy(config_dir: &Path) -> Result<Graph, String> {
    let path = legacy_path(config_dir);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(_) => return Ok(Graph::default()),
    };
    let raw = String::from_utf8_lossy(&bytes);
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Ok(Graph::default());
    };
    let Some(object) = parsed.as_object() else {
        return Ok(Graph::default());
    };
    let mut graph = Graph::default();
    if let Some(items) = object.get("entities").and_then(Value::as_array) {
        for item in items {
            let Some(object) = item.as_object() else {
                continue;
            };
            if object.get("name").is_some_and(|value| value.is_string()) {
                graph.entities.push(parse_entity(item));
            }
        }
    }
    if let Some(items) = object.get("relations").and_then(Value::as_array) {
        for item in items {
            if !item.is_object() {
                return Ok(Graph::default());
            }
            graph.relations.push(parse_relation(item));
        }
    }
    Ok(graph)
}

fn compact(value: &Value) -> Result<String, String> {
    serde_json::to_string(value).map_err(|err| err.to_string())
}

fn save_graph(config_dir: &Path, graph: &Graph) -> Result<(), String> {
    let mut lines = Vec::with_capacity(graph.entities.len() + graph.relations.len());
    for entity in &graph.entities {
        lines.push(compact(&json!({
            "type": "entity",
            "name": entity.name,
            "entityType": entity.entity_type,
            "observations": entity.observations,
        }))?);
    }
    for relation in &graph.relations {
        lines.push(compact(&json!({
            "type": "relation",
            "from": relation.from,
            "to": relation.to,
            "relationType": relation.relation_type,
        }))?);
    }
    fs::create_dir_all(config_dir).map_err(|err| io_error("mkdir", config_dir, &err))?;
    let path = graph_path(config_dir);
    fs::write(&path, lines.join("\n")).map_err(|err| io_error("open", &path, &err))
}

fn graph_value(graph: &Graph) -> Value {
    json!({
        "entities": graph.entities,
        "relations": graph.relations,
    })
}

fn config_dir(args: &Value) -> Result<PathBuf, String> {
    let raw = args
        .get("__configDir")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if raw.is_empty() {
        return Err("missing internal memory configDir".to_string());
    }
    Ok(PathBuf::from(raw))
}

fn exec(args: &Value, run: impl FnOnce(&Path) -> Result<Value, String>) -> ToolResult {
    let dir = match config_dir(args) {
        Ok(dir) => dir,
        Err(error) => return ToolResult::json_error(&json!({ "error": error })),
    };
    match run(&dir) {
        Ok(value) => ToolResult::json(&value),
        Err(error) => ToolResult::json_error(&json!({ "error": error })),
    }
}

fn exec_delete(args: &Value, run: impl FnOnce(&Path) -> Result<(), String>) -> ToolResult {
    let dir = match config_dir(args) {
        Ok(dir) => dir,
        Err(error) => return ToolResult::json_error(&json!({ "error": error })),
    };
    match run(&dir) {
        Ok(()) => ToolResult::text(""),
        Err(error) => ToolResult::json_error(&json!({ "error": error })),
    }
}

pub fn create_entities(args: &Value, _workspace_root: &Path) -> ToolResult {
    exec(args, |dir| {
        let mut graph = load_jsonl(dir)?;
        let list = match args.get("entities") {
            Some(Value::Array(items)) => items.clone(),
            _ => Vec::new(),
        };
        let created = list
            .iter()
            .filter(|item| {
                let Some(object) = item.as_object() else {
                    return false;
                };
                object.get("name").is_some_and(is_truthy)
                    && !graph
                        .entities
                        .iter()
                        .any(|existing| Some(existing.name.as_str()) == object["name"].as_str())
            })
            .cloned()
            .collect::<Vec<_>>();
        graph.entities.extend(created.iter().map(parse_entity));
        save_graph(dir, &graph)?;
        Ok(Value::Array(created))
    })
}

pub fn create_relations(args: &Value, _workspace_root: &Path) -> ToolResult {
    exec(args, |dir| {
        let mut graph = load_jsonl(dir)?;
        let list = match args.get("relations") {
            Some(Value::Array(items)) => items.clone(),
            _ => Vec::new(),
        };
        let created = list
            .iter()
            .filter(|item| {
                let Some(object) = item.as_object() else {
                    return false;
                };
                let from = object.get("from").is_some_and(is_truthy);
                let to = object.get("to").is_some_and(is_truthy);
                let relation_type = object.get("relationType").is_some_and(is_truthy);
                if !(from && to && relation_type) {
                    return false;
                }
                !graph.relations.iter().any(|existing| {
                    Some(existing.from.as_str()) == object["from"].as_str()
                        && Some(existing.to.as_str()) == object["to"].as_str()
                        && Some(existing.relation_type.as_str()) == object["relationType"].as_str()
                })
            })
            .cloned()
            .collect::<Vec<_>>();
        graph.relations.extend(created.iter().map(parse_relation));
        save_graph(dir, &graph)?;
        Ok(Value::Array(created))
    })
}

pub fn add_observations(args: &Value, _workspace_root: &Path) -> ToolResult {
    exec(args, |dir| {
        let mut graph = load_jsonl(dir)?;
        let list = match args.get("observations") {
            Some(Value::Array(items)) => items.clone(),
            _ => Vec::new(),
        };
        let mut results = Vec::new();
        for item in &list {
            let object = item.as_object();
            let entity_name = object.and_then(|value| value.get("entityName"));
            let display_name = match entity_name {
                Some(value) => js_string(value),
                None => "undefined".to_string(),
            };
            let Some(entity) = graph
                .entities
                .iter_mut()
                .find(|entity| Some(entity.name.as_str()) == entity_name.and_then(Value::as_str))
            else {
                return Err(format!("Entity with name {display_name} not found"));
            };
            let contents = string_list(object.and_then(|value| value.get("contents")));
            let added = contents
                .into_iter()
                .filter(|content| !entity.observations.contains(content))
                .collect::<Vec<_>>();
            entity.observations.extend(added.iter().cloned());
            results.push(json!({
                "entityName": entity_name.cloned().unwrap_or(Value::Null),
                "addedObservations": added,
            }));
        }
        save_graph(dir, &graph)?;
        Ok(Value::Array(results))
    })
}

pub fn delete_entities(args: &Value, _workspace_root: &Path) -> ToolResult {
    exec_delete(args, |dir| {
        let mut graph = load_jsonl(dir)?;
        let names = string_list(args.get("entityNames"))
            .into_iter()
            .collect::<std::collections::HashSet<_>>();
        graph
            .entities
            .retain(|entity| !names.contains(&entity.name));
        graph
            .relations
            .retain(|relation| !names.contains(&relation.from) && !names.contains(&relation.to));
        save_graph(dir, &graph)
    })
}

pub fn delete_observations(args: &Value, _workspace_root: &Path) -> ToolResult {
    exec_delete(args, |dir| {
        let mut graph = load_jsonl(dir)?;
        let list = match args.get("deletions") {
            Some(Value::Array(items)) => items.clone(),
            _ => Vec::new(),
        };
        for deletion in &list {
            let Some(object) = deletion.as_object() else {
                continue;
            };
            let Some(name) = object.get("entityName").and_then(Value::as_str) else {
                continue;
            };
            let Some(entity) = graph.entities.iter_mut().find(|entity| entity.name == name) else {
                continue;
            };
            let drop = string_list(object.get("observations"))
                .into_iter()
                .collect::<std::collections::HashSet<_>>();
            entity
                .observations
                .retain(|observation| !drop.contains(observation));
        }
        save_graph(dir, &graph)
    })
}

pub fn delete_relations(args: &Value, _workspace_root: &Path) -> ToolResult {
    exec_delete(args, |dir| {
        let mut graph = load_jsonl(dir)?;
        let list = match args.get("relations") {
            Some(Value::Array(items)) => items.clone(),
            _ => Vec::new(),
        };
        graph.relations.retain(|relation| {
            !list.iter().any(|deletion| {
                let Some(object) = deletion.as_object() else {
                    return false;
                };
                Some(relation.from.as_str()) == object.get("from").and_then(Value::as_str)
                    && Some(relation.to.as_str()) == object.get("to").and_then(Value::as_str)
                    && Some(relation.relation_type.as_str())
                        == object.get("relationType").and_then(Value::as_str)
            })
        });
        save_graph(dir, &graph)
    })
}

pub fn read_graph(args: &Value, _workspace_root: &Path) -> ToolResult {
    exec(args, |dir| Ok(graph_value(&load_jsonl(dir)?)))
}

pub fn search_nodes(args: &Value, _workspace_root: &Path) -> ToolResult {
    exec(args, |dir| {
        let query = arg_string(args, "query").trim().to_string();
        if query.is_empty() {
            return Err("query is required".to_string());
        }
        let needle = query.to_lowercase();
        let graph = load_jsonl(dir)?;
        let entities = graph
            .entities
            .into_iter()
            .filter(|entity| {
                entity.name.to_lowercase().contains(&needle)
                    || entity.entity_type.to_lowercase().contains(&needle)
                    || entity
                        .observations
                        .iter()
                        .any(|observation| observation.to_lowercase().contains(&needle))
            })
            .collect::<Vec<_>>();
        let names = entities
            .iter()
            .map(|entity| entity.name.clone())
            .collect::<std::collections::HashSet<_>>();
        let relations = graph
            .relations
            .into_iter()
            .filter(|relation| names.contains(&relation.from) || names.contains(&relation.to))
            .collect::<Vec<_>>();
        Ok(json!({ "entities": entities, "relations": relations }))
    })
}

pub fn open_nodes(args: &Value, _workspace_root: &Path) -> ToolResult {
    exec(args, |dir| {
        let names = string_list(args.get("names"));
        if names.is_empty() {
            return Err("names is required".to_string());
        }
        let graph = load_jsonl(dir)?;
        let wanted = names.into_iter().collect::<std::collections::HashSet<_>>();
        let entities = graph
            .entities
            .into_iter()
            .filter(|entity| wanted.contains(&entity.name))
            .collect::<Vec<_>>();
        let found = entities
            .iter()
            .map(|entity| entity.name.clone())
            .collect::<std::collections::HashSet<_>>();
        let relations = graph
            .relations
            .into_iter()
            .filter(|relation| found.contains(&relation.from) || found.contains(&relation.to))
            .collect::<Vec<_>>();
        Ok(json!({ "entities": entities, "relations": relations }))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_missing_fields_like_js() {
        let entity = parse_entity(&json!({ "name": 1, "observations": [2, null] }));
        assert_eq!(entity.name, "1");
        assert_eq!(entity.entity_type, "");
        assert_eq!(entity.observations, vec!["2", "null"]);
    }
}
