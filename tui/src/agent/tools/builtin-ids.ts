// 复制自 agent-service@8cce5c34 business/tools/builtin-ids.ts（fork，剪除面无）。
// 内置工具包固定 id（叶子常量，避免 tools ↔ 注册中心环依赖）。
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('builtin-ids', 'tool', 'basic')

export const BUILTIN_PLUGIN_ID = 'hub:builtin'
export const BUILTIN_PLUGIN_NAME = '内置工具'

log.debug(
  { pluginId: BUILTIN_PLUGIN_ID, pluginName: BUILTIN_PLUGIN_NAME, event: 'builtin_ids.defined' },
  'builtin plugin ids configured',
)
