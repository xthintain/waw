// POSIX 黑名单规则测试（任何平台都跑：这些规则是否命中只取决于命令文本）。
//
// 与 shell-policy-win32.test.ts 成对：那份证明 Windows 规则在 win32 生效，这份证明
// POSIX 规则在 Linux 上真的拦得住 —— 在此之前，Linux 侧只有 `rm -rf` 一族被覆盖，
// `sudo`/`mkfs`/`dd` 之外还有若干改机器状态的命令没有规则。
import { describe, expect, test } from 'vitest'
import { DEFAULT_SHELL_BLACKLIST, evaluateShellPolicy } from '../src/business/settings/shell-policy'

const policy = { whitelist: [] as string[], blacklist: DEFAULT_SHELL_BLACKLIST }

describe('DEFAULT_SHELL_BLACKLIST POSIX 规则', () => {
  // 断言「被拦下」而非「被哪条规则拦下」：本文件的 matchShellGlob 大小写不敏感，
  // 先列出的规则会先命中（`rm -R` 命中 `rm -r *`）。规则顺序是策略细节，拦不拦得住
  // 才是这份测试要钉住的事实。
  test.each([
    'sudo rm -rf /',
    'sudo',
    'doas rm -rf /',
    'rm -rf /tmp/x',
    'rm -fr /tmp/x',
    'rm -r /tmp/x',
    'rm -R /tmp/x',
    'mkfs.ext4 /dev/sda1',
    'dd if=/dev/zero of=/dev/sda',
    'dd of=/dev/sda if=/dev/zero',
    'shutdown -h now',
    'reboot',
    'poweroff',
    'halt',
    'history -c',
    ':(){ :|:& };:',
  ])('拦截 %s', (command) => {
    const r = evaluateShellPolicy(command, policy)
    expect(r.ok, `${command} 应被拦截`).toBe(false)
    if (!r.ok) expect(r.matchedRule, `${command} 应给出命中规则`).toBeTruthy()
  })

  test('普通命令不受误伤', () => {
    for (const cmd of ['ls -la', 'git status', 'pnpm test', 'grep -rn foo src']) {
      expect(evaluateShellPolicy(cmd, policy), cmd).toEqual({ ok: true })
    }
  })

  // glob 是整行匹配，`rm -rf *` 不覆盖 `rm -fr *`，反之亦然 —— 两种写法都得列，
  // 否则改一个字母就能绕过。
  test('rm 的标志顺序不能绕过', () => {
    for (const cmd of ['rm -rf /x', 'rm -fr /x', 'rm -r /x', 'rm -R /x']) {
      expect(evaluateShellPolicy(cmd, policy).ok, cmd).toBe(false)
    }
  })

  // `dd of=` 是写入侧：只写重定向就无法命中 `dd of=/dev/sda if=/dev/zero` 这种
  // 参数顺序，而它正是最典型的整盘覆盖写法。
  test('dd 的读写两侧都覆盖', () => {
    for (const cmd of ['dd if=/dev/sda of=x.img', 'dd of=/dev/sda if=/dev/zero']) {
      expect(evaluateShellPolicy(cmd, policy).ok, cmd).toBe(false)
    }
  })
})
