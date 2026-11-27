// Windows 上选 PowerShell：按本机实际装的那个，而不是假定 pwsh 7。
//
// 原装 Windows 11 只带 Windows PowerShell 5.1（powershell.exe），pwsh.exe 是可选安装。
// 直接 spawn 'pwsh.exe' 在没装 PS7 的机器上必 ENOENT —— shell::exec、web::fetch、
// 插件安装等所有经 run-shell 的工具会一起失效。
import { readdirSync } from 'node:fs'
import { delimiter } from 'node:path'

const isWin = process.platform === 'win32'

/** 某可执行文件在本机是否存在。注入进来，选择逻辑才可单测。 */
export type ShellProbe = (executable: string) => boolean

/** env 里的 PATH（Windows 的环境对象可能把键拼成 `Path`）。 */
function pathEntries(env: NodeJS.ProcessEnv): string {
  return env.PATH ?? env.Path ?? ''
}

/** 目录项比较按平台语义：Windows 大小写不敏感。 */
function entryName(name: string): string {
  return isWin ? name.toLowerCase() : name
}

/**
 * `dir` 里是否列着 `executable`？
 *
 * 这里不能只用 existsSync：App Execution Alias（winget / Store 装的 PowerShell 7）
 * 是 reparse point，`stat` 对它报 EACCES 或 ENOENT，而目录列表与 `where.exe` 都看得见。
 * 读目录才是诚实的探测——这也让「装了 pwsh 就用 pwsh」在该平台最常见的安装方式上成立。
 */
function listsExecutable(dir: string, executable: string): boolean {
  try {
    const wanted = entryName(executable)
    return readdirSync(dir).some((entry) => entryName(entry) === wanted)
  } catch {
    // 不可读的 PATH 项不可能装着它
    return false
  }
}

/** 在 env 的 PATH 目录里找 `executable`（`where.exe` 的语义）。 */
export function probeOnPath(executable: string, env: NodeJS.ProcessEnv): boolean {
  return pathEntries(env)
    .split(delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
    .some((dir) => listsExecutable(dir, executable))
}

/**
 * Windows 上真正要跑的 PowerShell。
 *
 * `pwsh.exe` 是 PowerShell 7+，Windows 11 不自带；只有内置 5.1 的机器上盲选 pwsh
 * 会让每个经 run-shell 的工具报 ENOENT。先探测：`pwsh` → 内置 `powershell` 5.1。
 * 钉死的 `WAW_PWSH_PATH` 直接采信（钉住就是钉住）。
 *
 * 两者都没有时不回落 cmd：命令是按 PowerShell 引号写的，cmd 会改写它们；
 * 保持返回 `pwsh.exe`，让报错至少指出期望的是什么。
 */
export function pickWindowsShell(env: NodeJS.ProcessEnv, probe: ShellProbe): string {
  const pwshPath = (env.WAW_PWSH_PATH ?? '').trim()
  if (pwshPath) return pwshPath
  if (probe('pwsh.exe')) return 'pwsh.exe'
  if (probe('powershell.exe')) return 'powershell.exe'
  return 'pwsh.exe'
}
