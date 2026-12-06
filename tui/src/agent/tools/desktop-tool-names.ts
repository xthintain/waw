/**
 * Authoritative builtin tool names of the shared pack (deduped vs agent-service
 * catalog) plus TUI-only `plugin::help`.
 *
 * ONE pack, two hosts: the CLI and the desktop both register everything here, and
 * the differences are which HOST SURFACES exist (see `HOST_SURFACE_TOOLS`), not a
 * smaller tool set. The name list is the assertion the registrar checks, so a
 * renamed tool fails at boot instead of quietly vanishing.
 */
export const DESKTOP_TOOL_NAMES = [
  'fs::read_file',
  'fs::stat_path',
  'fs::write_file',
  'fs::list_dir',
  'fs::mkdir',
  'fs::remove',
  'fs::move',
  'shell::disable',
  'shell::enable',
  'shell::exec',
  'shell::list',
  'shell::register',
  'shell::set_proxy',
  'web::fetch',
  'web::search',
  'code::map',
  'code::syntax',
  'workspace::read_image',
  'workspace::switch',
  'session::search_context',
  'session::read_compacted',
  'session::set_title',
  'cmd::apply_patch',
  'cmd::goal::get',
  'cmd::goal::update',
  'cmd::goal::control',
  'cmd::design::open',
  'cmd::design::add_node',
  'cmd::design::update_node',
  'cmd::design::move_node',
  'cmd::design::delete_node',
  'cmd::design::start_node',
  'cmd::design::complete_node',
  'cmd::design::confirm_node',
  'cmd::design::run',
  'cmd::design::verify',
  'cmd::design::close',
  'cmd::design::get',
  'cmd::plan::clear',
  'cmd::plan::create',
  'cmd::plan::add_todo',
  'cmd::plan::delete_todo',
  'cmd::plan::get',
  'cmd::plan::update',
  'cmd::plan::update_todo',
  'cmd::scheduler',
  'cmd::subagent',
  'cmd::task',
  'workflow::build_link',
  'workflow::explore',
  'workflow::fill_run',
  'workflow::get_node_info',
  'workflow::get_run',
  'workflow::get_template',
  'workflow::list_nodes',
  'workflow::list_runs',
  'workflow::list_templates',
  'workflow::patch_template',
  'workflow::run',
  'workflow::save_template',
  'workflow::update_template',
  'workflow::validate',
  'plugin::configure',
  'plugin::import',
  'plugin::install',
  'plugin::list',
  'plugin::reload',
  'plugin::search',
  'plugin::uninstall',
  'plugin::help',
  'github::search',
  'github::inspect',
  'skill::read',
  'spec::analyze',
  'spec::checklist',
  'spec::clarify',
  'spec::constitution',
  'spec::contracts',
  'spec::data-model',
  'spec::implement',
  'spec::index',
  'spec::new',
  'spec::plan',
  'spec::quickstart',
  'spec::read',
  'spec::research',
  'spec::specify',
  'spec::tasks',
  'spec::tests',
  'spec::verify',
  'slash::scan',
  'tool::load',
  'tool::search',
  'sandbox::e2b',
  'sandbox::envd',
  'mem::add_observations',
  'mem::create_entities',
  'mem::create_relations',
  'mem::delete_entities',
  'mem::delete_observations',
  'mem::delete_relations',
  'mem::open_nodes',
  'mem::read_graph',
  'mem::search_nodes',
  'llm::list_models',
  'bdy::cp',
  'bdy::ls',
  'bdy::mkdir',
  'bdy::mv',
  'bdy::rm',
  'bdy::search',
  'browser_use',
  'ui::present',
  'ui::report',
  'ui::suggest',
  'misc::ask_human',
  'misc::calc',
  'misc::echo',
  'misc::now',
  'misc::remote_agent_daemon',
  'host::restart',
] as const

export type DesktopToolName = (typeof DESKTOP_TOOL_NAMES)[number]

export const DESKTOP_TOOL_NAME_SET = new Set<string>(DESKTOP_TOOL_NAMES)

/**
 * The tools that belong to a DRAWABLE host surface rather than to the pack.
 *
 * `ui::present` waits for a click in a gallery, `ui::report` writes into a side
 * pane, `ui::suggest` draws chips under the reply, `cmd::task` hands a job to a
 * conversation that will still exist when the job ends, and
 * `misc::remote_agent_daemon` supervises a long-lived HTTP hub. A host without
 * the surface omits the tool entirely: a tool that can only refuse costs a turn
 * and teaches the model that the capability does not exist, in the worst way.
 *
 * Everything else is the pack, and both hosts register it.
 */
export const HOST_SURFACE_TOOLS = new Set<string>([
  'ui::present',
  'ui::report',
  'ui::suggest',
  'cmd::task',
  'misc::remote_agent_daemon',
  // Restarting needs a supervisor that can bring the process back; only the
  // HTTP host has one.
  'host::restart',
])
