// 与 desktop/agent-desktop/src/lib/fs-path.test.ts 保持同一组用例：两个包各有
// 独立构建链，不能互相 import 源码，靠同构测试防止实现漂移。
import { describe, expect, it } from 'vitest'
import {
  fsPathName,
  isAbsoluteFsPath,
  joinFsPath,
  localFsCrumbs,
  parentFsPath,
  trimTrailingSep,
} from '../src/lib/fs-path'

describe('isAbsoluteFsPath', () => {
  it('accepts POSIX, drive and UNC paths', () => {
    expect(isAbsoluteFsPath('/home/me')).toBe(true)
    expect(isAbsoluteFsPath('C:\\work\\app')).toBe(true)
    expect(isAbsoluteFsPath('D:/work/app')).toBe(true)
    expect(isAbsoluteFsPath('\\\\server\\share')).toBe(true)
  })

  it('rejects relative paths and empty input', () => {
    expect(isAbsoluteFsPath('work/app')).toBe(false)
    expect(isAbsoluteFsPath('C:work')).toBe(false)
    expect(isAbsoluteFsPath('   ')).toBe(false)
  })
})

describe('trimTrailingSep', () => {
  it('keeps roots intact', () => {
    expect(trimTrailingSep('/')).toBe('/')
    expect(trimTrailingSep('C:\\')).toBe('C:\\')
    expect(trimTrailingSep('C:/')).toBe('C:/')
  })

  it('drops redundant trailing separators', () => {
    expect(trimTrailingSep('/home/me/')).toBe('/home/me')
    expect(trimTrailingSep('C:\\work\\\\')).toBe('C:\\work')
    expect(trimTrailingSep('D:/work/')).toBe('D:/work')
  })
})

describe('parentFsPath', () => {
  it('stops at POSIX and Windows roots', () => {
    expect(parentFsPath('/')).toBeNull()
    expect(parentFsPath('C:\\')).toBeNull()
    expect(parentFsPath('\\\\server\\share')).toBeNull()
  })

  it('walks one level up', () => {
    expect(parentFsPath('/home/me/app')).toBe('/home/me')
    expect(parentFsPath('C:\\work\\app')).toBe('C:\\work')
    expect(parentFsPath('C:\\work')).toBe('C:\\')
    expect(parentFsPath('D:/work/app')).toBe('D:/work')
    expect(parentFsPath('\\\\server\\share\\dir')).toBe('\\\\server\\share')
  })
})

describe('joinFsPath', () => {
  it('uses the base separator', () => {
    expect(joinFsPath('/', 'app')).toBe('/app')
    expect(joinFsPath('/home/me', 'app')).toBe('/home/me/app')
    expect(joinFsPath('C:\\', 'app')).toBe('C:\\app')
    expect(joinFsPath('C:\\work', 'app')).toBe('C:\\work\\app')
    expect(joinFsPath('D:/work', 'app')).toBe('D:/work/app')
  })
})

describe('fsPathName', () => {
  it('reports the last segment or the drive', () => {
    expect(fsPathName('/home/me/app/')).toBe('app')
    expect(fsPathName('C:\\work\\app')).toBe('app')
    expect(fsPathName('C:\\')).toBe('C:')
  })

  it('splits Windows paths on backslashes', () => {
    expect(fsPathName('D:\\workspace\\waw')).toBe('waw')
    expect(fsPathName('D:\\workspace\\waw\\')).toBe('waw')
    expect(fsPathName('d:/workspace/waw')).toBe('waw')
  })
})

describe('localFsCrumbs', () => {
  it('starts at the only root the path has', () => {
    expect(localFsCrumbs('/home/me/app')).toEqual([
      { label: '/', path: '/' },
      { label: 'home', path: '/home' },
      { label: 'me', path: '/home/me' },
      { label: 'app', path: '/home/me/app' },
    ])
    expect(localFsCrumbs('C:\\work\\app')).toEqual([
      { label: 'C:\\', path: 'C:\\' },
      { label: 'work', path: 'C:\\work' },
      { label: 'app', path: 'C:\\work\\app' },
    ])
    expect(localFsCrumbs('\\\\server\\share\\dir')).toEqual([
      { label: '\\\\server\\share', path: '\\\\server\\share' },
      { label: 'dir', path: '\\\\server\\share\\dir' },
    ])
  })

  it('keeps drive roots clickable when the path is already the root', () => {
    expect(localFsCrumbs('D:\\')).toEqual([{ label: 'D:\\', path: 'D:\\' }])
    expect(localFsCrumbs('D:/')).toEqual([{ label: 'D:\\', path: 'D:\\' }])
  })
})
