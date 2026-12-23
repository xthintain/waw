pub mod apply_patch;
pub mod bdy;
pub mod code_map;
pub mod file_atomic;
pub mod fs;
pub mod github;
pub mod github_http;
pub mod github_plan;
pub mod github_projection;
pub mod github_rank;
pub mod github_search;
pub mod goal;
pub mod llm;
pub mod memory;
pub mod misc;
pub mod patch_text;
pub mod path_fence;
pub mod plan;
pub mod plan_core;
pub mod plan_templates;
pub mod result;
pub mod sandbox;
pub mod skill;
pub mod spec;
pub mod spec_ops;
pub mod spec_sections;
pub mod spec_store;
pub mod syntax;
pub mod text_encoding;
pub mod web;

use result::ToolResult;
use serde_json::Value;
use std::path::Path;

pub type ToolFn = fn(&Value, &Path) -> ToolResult;

/// The tools this build actually implements.
///
/// Descriptions and schemas deliberately do NOT live here: the TS registry is
/// still the single source of truth for what the model sees. This list is only
/// the execution surface, and a name missing here is a bug in the host wiring,
/// not a silent fallback (the TS wrapper keeps its own handler until the
/// feature flag says otherwise).
pub fn catalog() -> Vec<(&'static str, ToolFn)> {
    vec![
        ("misc::echo", misc::echo),
        ("misc::calc", misc::calc),
        ("misc::now", misc::now),
        ("fs::read_file", fs::read_file),
        ("fs::write_file", fs::write_file),
        ("fs::stat_path", fs::stat_path),
        ("fs::list_dir", fs::list_dir),
        ("fs::mkdir", fs::mkdir),
        ("fs::remove", fs::remove),
        ("fs::move", fs::move_path),
        ("code::map", code_map::run),
        ("code::syntax", syntax::run),
        ("github::inspect", github::inspect),
        ("github::search", github_search::search_tool),
        ("web::fetch", web::fetch),
        ("web::search", web::search),
        ("cmd::apply_patch", apply_patch::run),
        ("sandbox::envd", sandbox::envd),
        ("cmd::goal::get", goal::get),
        ("cmd::goal::update", goal::update),
        ("cmd::goal::control", goal::control),
        ("llm::list_models", llm::list_models),
        ("cmd::plan::create", plan::create),
        ("cmd::plan::add_todo", plan::add_todo),
        ("cmd::plan::update_todo", plan::update_todo),
        ("cmd::plan::delete_todo", plan::delete_todo),
        ("cmd::plan::update", plan::update),
        ("cmd::plan::clear", plan::clear),
        ("cmd::plan::get", plan::get),
        ("mem::create_entities", memory::create_entities),
        ("mem::create_relations", memory::create_relations),
        ("mem::add_observations", memory::add_observations),
        ("mem::delete_entities", memory::delete_entities),
        ("mem::delete_observations", memory::delete_observations),
        ("mem::delete_relations", memory::delete_relations),
        ("mem::read_graph", memory::read_graph),
        ("mem::search_nodes", memory::search_nodes),
        ("mem::open_nodes", memory::open_nodes),
        ("spec::index", spec::index),
        ("spec::read", spec::read),
        ("spec::new", spec::new_feature),
        ("spec::specify", spec::specify),
        ("spec::clarify", spec::clarify),
        ("spec::plan", spec::plan),
        ("spec::research", spec::research),
        ("spec::data-model", spec::data_model),
        ("spec::contracts", spec::contracts),
        ("spec::quickstart", spec::quickstart),
        ("spec::tasks", spec::tasks),
        ("spec::tests", spec::tests),
        ("spec::analyze", spec::analyze),
        ("spec::checklist", spec::checklist),
        ("spec::implement", spec::implement),
        ("spec::verify", spec::verify),
        ("spec::constitution", spec::constitution),
    ]
}
