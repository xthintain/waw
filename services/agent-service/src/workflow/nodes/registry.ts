import { executeAgentNode } from './agent.node'
import { executeInputJsonNode, executeInputTextNode } from './input.node'
import { executeOutputNode } from './output.node'
import { executeToolNode } from './tool.node'
import type { NodeExecutor } from './exec-types'
import {
  executeInputBooleanNode,
  executeInputFloatNode,
  executeInputIntNode,
  executeJsonGetNode,
  executeNoteNode,
  executeSwitchNode,
  executeTextCombineNode,
  executeTextTemplateNode,
} from './utility.node'

export type { NodeExecContext, NodeExecutor } from './exec-types'

const EXECUTORS: Record<string, NodeExecutor> = {
  InputText: executeInputTextNode,
  InputJson: executeInputJsonNode,
  InputInt: executeInputIntNode,
  InputFloat: executeInputFloatNode,
  InputBoolean: executeInputBooleanNode,
  Agent: executeAgentNode,
  Tool: executeToolNode,
  Output: executeOutputNode,
  TextCombine: executeTextCombineNode,
  TextTemplate: executeTextTemplateNode,
  JsonGet: executeJsonGetNode,
  Switch: executeSwitchNode,
  Note: executeNoteNode,
}

export function getNodeExecutor(classType: string): NodeExecutor | undefined {
  return EXECUTORS[classType]
}
