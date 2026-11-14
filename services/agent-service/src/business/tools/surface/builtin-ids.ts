/** 内置工具包在 Plugin Hub 中的固定 id（叶子常量，避免 tools ↔ plugin-hub 环依赖） */
import { layerLogger } from '../../../shared/logger'

const log = layerLogger('builtin-ids', 'tool', 'basic')

export const BUILTIN_PLUGIN_ID = 'hub:builtin'
export const BUILTIN_PLUGIN_NAME = '内置工具'

log.debug(
  { pluginId: BUILTIN_PLUGIN_ID, pluginName: BUILTIN_PLUGIN_NAME, event: 'builtin_ids.defined' },
  'builtin plugin ids configured',
)
