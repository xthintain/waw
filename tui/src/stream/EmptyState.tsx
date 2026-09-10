import { Box, Text } from 'ink'

const suggestions = [
  { chev: '❯', t: '部署当前服务', d: 'deploy' },
  { chev: '❯', t: '查一下依赖版本', d: 'inspect' },
  { chev: '❯', t: '讲讲这个仓库', d: 'explain' },
]

const changelog = [
  ['v0.1.99', '09-10', '视口管线 · 帧预算 · 滚动 · IME'],
  ['v0.1.98', '09-09', '工具 / 插件 Hub'],
  ['v0.1.97', '09-08', '独立 CLI 形态'],
]

const tips = [
  ['/ · @', 'commands · files'],
  ['ctrl+e', 'expand a turn'],
  ['y / n / e', 'approve · deny'],
]

/** First-run empty panel (design board T0) — WAW info · starter prompts · changelog · tips. */
export function EmptyState() {
  return (
    <Box flexDirection="column" alignItems="center" paddingY={1}>
      <Text color="#45E0C0" bold>
        WAW
      </Text>
      <Text color="#5B6B80">
        your agent in the terminal <Text color="#5B6B80">v0.1.99</Text>
      </Text>
      <Text color="#5B6B80">Ask anything — it plans, runs tools, and streams the answer.</Text>
      {/* starter prompts */}
      <Box gap={2} paddingY={1}>
        {suggestions.map((s) => (
          <Box key={s.t}>
            <Text color="#45E0C0">{s.chev} </Text>
            <Text>{s.t}</Text>
            <Text color="#5B6B80"> · {s.d}</Text>
          </Box>
        ))}
      </Box>
      {/* two columns */}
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
