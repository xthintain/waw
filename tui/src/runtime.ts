// 运行时单例：CLI 单实例，config → composition（agent 内核）→ RunController 组装一次。
// 独立 CLI 形态：无 gateway/WS——runner 进程内直驱，LLM 走 ~/.waw/tui/config.json + WAW_LLM_* env。
import { loadConfig } from './config/env.js'
import { createComposition } from './agent/composition.js'
import { RunController } from './state/run-controller.js'

const config = loadConfig()
const composition = createComposition({
  workspaceRoot: config.workspaceRoot,
  llmConfig: config.llm,
})
const controller = new RunController(composition, config)

export { config, composition, controller }
