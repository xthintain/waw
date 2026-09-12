import { Box, Text } from 'ink'
import type { MountRequest, PluginUIRender } from '../model.js'

/**
 * A frontend-owned sample plugin that proves the ecosystem wiring — the analog
 * of `kernelFeed()`. It claims all three slots and self-reports its lifecycle
 * + child PIDs. The real backend plugin service mounts a plugin the same way.
 */

const findings = [
  { sev: 'err' as const, txt: '未处理 abort 在上传路径', loc: 'a/upload.ts:41' },
  { sev: 'warn' as const, txt: 'shell::exec 未设 timeout', loc: 'p/run.ts:12' },
  { sev: 'warn' as const, txt: 'jwt 过期未刷新', loc: 'g/auth.ts:88' },
  { sev: 'warn' as const, txt: 'fs::write 无白名单校验', loc: 'w/fs.ts' },
]

const ScanUI: PluginUIRender = () => (
  <Box flexDirection="column">
    <Text color="#5B6B80">scanned 312 files · findings 2 err · 9 warn</Text>
    <Box flexDirection="column" paddingY={1}>
      {findings.map((f) => (
        <Box key={f.txt}>
          <Text color={f.sev === 'err' ? '#FA6B6B' : '#F5B942'} bold>
            {f.sev.toUpperCase()}{' '}
          </Text>
          <Text>{f.txt}</Text>
          <Text color="#5B6B80"> {f.loc}</Text>
        </Box>
      ))}
    </Box>
    <Text color="#5B6B80">⋯ 9 warn · space=fix · enter=apply</Text>
  </Box>
)

const InboxUI: PluginUIRender = () => (
  <Box flexDirection="column">
    {findings.map((f) => (
      <Box key={f.txt}>
        <Text color={f.sev === 'err' ? '#FA6B6B' : '#F5B942'}>● </Text>
        <Text>{f.txt}</Text>
      </Box>
    ))}
  </Box>
)

const WatchUI: PluginUIRender = ({ lifecycle, pids }) => (
  <Text>
    <Text color="#9D8CFF">✳</Text> <Text color="#D8E0EE">defect</Text>{' '}
    <Text color={lifecycle === 'active' ? '#4ADE80' : '#F5B942'}>[{lifecycle}]</Text>{' '}
    <Text color="#5B6B80">pid {pids.join(',')}</Text>
  </Text>
)

/**
 * The sample `defect` plugin's mount requests, claimed across all three slots.
 * The stub kernel pushes these as `pluginMount` events at boot, so the app mounts
 * the ecosystem via the feed — not a hardcoded frontend call.
 */
export const defectMounts: MountRequest[] = [
  {
    uiId: 'defect.scan',
    plugin: 'defect',
    title: 'scan · defect',
    slot: 'overlay',
    key: 'ctrl+d',
    lifecycle: 'active',
    pids: [4213, 4214],
    render: ScanUI,
  },
  {
    uiId: 'defect.inbox',
    plugin: 'defect',
    title: 'defect · inbox',
    slot: 'panel',
    edge: 'right',
    key: 'ctrl+shift+b',
    lifecycle: 'active',
    pids: [4213],
    render: InboxUI,
  },
  {
    uiId: 'defect.watch',
    plugin: 'defect',
    title: 'defect',
    slot: 'topbar',
    key: 'ctrl+shift+w',
    lifecycle: 'active',
    pids: [4213],
    render: WatchUI,
  },
]
