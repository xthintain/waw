// 分割线：工具调用之间的明确分隔（用户设定）。随终端宽度；已推入 Static 的线不随 resize 重排。
import { Text, useWindowSize } from 'ink'
import { SYMBOL } from '../theme.js'

export function Separator() {
  const { columns } = useWindowSize()
  return <Text dimColor>{SYMBOL.hline.repeat(Math.max(columns, 24))}</Text>
}
