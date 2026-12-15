import { TREE_TOOL_NAMES } from './tree.js'

/**
 * Which desktop built-ins ride in `tools[]` every turn, and which wait for
 * `tool::search` + `tool::load`.
 *
 * This is a CONTEXT BUDGET, not "useful vs useless". Every tool stays
 * registered and behaves exactly like a core one once loaded — same handler,
 * same ToolContext (session, workspace, HITL), same admission for the rest of
 * the conversation. What changes is when its schema is paid for: 102 always-on
 * schemas cost about 64 KB per request before the system prompt.
 *
 * The list below is the set a turn cannot start without:
 *   - the loop and its safe primitives (shell, fenced file ops, patch, ask_human)
 *   - the workspace surfaces (switch, read_image)
 *   - the two discovery gates, which must never need discovery themselves
 *   - plan / goal / subagent, which the system prompt and pursuit playbooks
 *     name by hand (hiding them would make those rules read "the tool does not
 *     exist" and silently drop planning)
 *   - memory, which carries the user's standing preferences and the lessons of
 *     past runs: a turn that has to discover how to remember before it can do
 *     so forgets at exactly the wrong moment
 *   - conversation-context search, which the playbooks and the memory rule
 *     name by hand: "what did we already decide" is the first question of many
 *     turns, and a retrieval tool that itself needs a retrieval round cannot
 *     answer it
 *   - the chat surfaces and a background task slot
 *
 * Everything else loads on demand: spec, workflow, netdisk, sandbox, plugin
 * management, code intelligence, the remaining fs/shell helpers, and
 * scheduler. Keep the pack names in the system prompt
 * (`ON_DEMAND_RULE`) in step with this file.
 */
export const ALWAYS_ADVERTISED_DESKTOP_TOOLS = [
  // Loop + safe primitives (prefer fenced fs reads ahead of general shell).
  'fs::read_file',
  'fs::list_dir',
  'fs::write_file',
  'cmd::apply_patch',
  'shell::exec',
  'misc::ask_human',
  // The deterministic stub loop calls this one; the demo must not need a load.
  'misc::echo',
  // Workspace surfaces.
  'workspace::switch',
  'workspace::read_image',
  // Network and the extension gates.
  'web::fetch',
  'web::search',
  'tool::search',
  'tool::load',
  // The ecosystem's own help. It is the call made when something is already
  // wrong, so it must not itself depend on a discovery round succeeding.
  'plugin::help',
  'skill::read',
  // Memory: standing preferences and reusable lessons.
  'mem::create_entities',
  'mem::create_relations',
  'mem::add_observations',
  'mem::delete_entities',
  'mem::delete_observations',
  'mem::delete_relations',
  'mem::read_graph',
  'mem::search_nodes',
  'mem::open_nodes',
  // Conversation context: cross-session history search + pre-compaction archive
  // read-back. Named directly by the playbooks, memory rule, and compaction
  // summary footer, so neither can wait behind tool::load.
  'session::search_context',
  'session::read_compacted',
  // Prompt-driven planning and dispatch.
  // The design tree is named by the system prompt's design rule, and its
  // confirmation flow spans turns: a hidden `complete_node`/`confirm_node`/
  // `verify` would turn those instructions into dead calls after a compaction.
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
  'cmd::plan::get',
  'cmd::plan::update_todo',
  'cmd::plan::add_todo',
  'cmd::plan::delete_todo',
  // Closing a finished plan is a required step, and the end reminder names it
  // directly: a hidden `update` would turn that instruction into a dead call.
  'cmd::plan::update',
  'cmd::goal::get',
  'cmd::goal::update',
  'cmd::goal::control',
  'cmd::subagent',
  // Chat surfaces.
  'ui::report',
  'ui::present',
  'ui::suggest',
  'cmd::task',
  'session::set_title',
] as const

const ALWAYS = new Set<string>(ALWAYS_ADVERTISED_DESKTOP_TOOLS)
const TREE_TOOLS = new Set<string>(TREE_TOOL_NAMES)

/**
 * Does this registered name have to be admitted by `tool::load` before it is
 * offered or callable?
 *
 * Asked per name, per advertise, never captured at registration: a mechanism
 * registered later (or a dynamic tool) gets the same answer without having to
 * know this policy exists.
 */
export function isOnDemandDesktopTool(name: string): boolean {
  // The engineering-tree pack is conditional, not on-demand: the composition
  // advertises it per conversation by checking `.bdynd`, so it must never
  // require a `tool::load` round first.
  if (TREE_TOOLS.has(name)) return false
  return !ALWAYS.has(name)
}
