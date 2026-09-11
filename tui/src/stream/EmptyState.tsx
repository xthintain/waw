import { Box, Text } from 'ink'
import { starters } from './starters.js'

const changelog = [
  ['v0.1.99', '09-10', '视口管线 · 帧预算 · 滚动 · IME'],
  ['v0.1.98', '09-09', '工具 / 插件 Hub'],
  ['v0.1.97', '09-08', '独立 CLI 形态'],
]

const tips = [
  ['/ · @', 'commands · files'],
  ['ctrl+e', 'expand a turn'],
  ['ctrl+shift+l', 'layout mode'],
]

/**
 * First-run empty panel (design board T0) — WAW info · starter prompts ·
 * changelog · tips. The suggestions are tips in the empty view; up/down in the
 * app fills them into the prompt (see app key handling).
 */
export function EmptyState({ focused }: { focused: number }) {
  return (
    <Box flexDirection="column" alignItems="center" paddingY={1}>
      <Text color="#45E0C0" bold>
        WAW
      </Text>
      <Text color="#5B6B80">
        your agent in the terminal <Text color="#5B6B80">v0.1.99</Text>
      </Text>
      <Text color="#5B6B80">Ask anything — it plans, runs tools, and streams the answer.</Text>
      <Box gap={2} paddingY={1}>
        {starters.map((s, i) => (
          <Box key={s.text}>
            <Text color={i === focused ? '#45E0C0' : '#5B6B80'}>{i === focused ? '› ' : '❯ '}</Text>
            <Text color={i === focused ? '#45E0C0' : '#D8E0EE'} bold={i === focused}>
              {s.text}
            </Text>
            <Text color="#5B6B80"> · {s.desc}</Text>
          </Box>
        ))}
      </Box>
      <Box gap={2}>
        <Box flexDirection="column" paddingX={1}>
          <Text color="#5B6B80" bold>
            LATEST
          </Text>
          {changelog.map(([v, date, t]) => (
            <Box key={v}>
              <Text color="#45E0C0">{v}</Text>
              <Text color="#5B6B80"> {date} </Text>
              <Text>{t}</Text>
            </Box>
          ))}
        </Box>
        <Box flexDirection="column" paddingX={1}>
          <Text color="#5B6B80" bold>
            TIPS
          </Text>
          {tips.map(([k, t]) => (
            <Box key={k}>
              <Text color="#45E0C0">{k} </Text>
              <Text color="#5B6B80">{t}</Text>
            </Box>
          ))}
        </Box>
      </Box>
    </Box>
  )
}
