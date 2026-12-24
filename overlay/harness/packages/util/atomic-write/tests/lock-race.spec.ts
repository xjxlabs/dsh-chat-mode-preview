import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withFileLock } from '../src/index.ts'

const io = vi.hoisted(() => ({
  writes: [] as unknown[],
  stats: [] as unknown[],
  attempts: 0,
  removals: [] as unknown[],
  flags: [] as unknown[],
}))

vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  writeFile: async (_path: unknown, _data: unknown, options: { flag: string }) => {
    io.attempts++
    io.flags.push(options.flag)
    const error = io.writes.shift()
    if (error) throw error
  },
  lstat: async () => {
    const error = io.stats.shift()
    if (error) throw error
    return {}
  },
  rm: async (path: unknown) => { io.removals.push(path) },
}))

const failure = (code: string): Error => Object.assign(new Error(code), { code })

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  io.writes.length = io.stats.length = io.removals.length = io.flags.length = 0
  io.attempts = 0
})

describe('exclusive writer lock release races', () => {
  it('reacquires with wx after EPERM followed by ENOENT', async () => {
    io.writes.push(failure('EPERM'))
    io.stats.push(failure('ENOENT'))
    const operation = vi.fn(async () => 'committed')
    const result = withFileLock('target', operation).catch((error: unknown) => error)
    await vi.runAllTimersAsync()
    expect(await result).toBe('committed')
    expect(io.attempts).toBe(2)
    expect(io.flags).toEqual(['wx', 'wx'])
    expect(operation).toHaveBeenCalledTimes(1)
    expect(io.removals).toEqual(['target.lock'])
  })

  it('bounds missing-lock retries and preserves persistent EPERM', async () => {
    const denied = failure('EPERM')
    io.writes.push(denied, denied, denied)
    io.stats.push(failure('ENOENT'), failure('ENOENT'))
    const operation = vi.fn(async () => {})
    const result = withFileLock('target', operation).catch((error: unknown) => error)
    await vi.runAllTimersAsync()
    expect(await result).toBe(denied)
    expect(io.attempts).toBe(2)
    expect(operation).not.toHaveBeenCalled()
    expect(io.removals).toEqual([])
  })

  it('does not reinterpret an inaccessible lock path as disappearance', async () => {
    const denied = failure('EPERM')
    io.writes.push(denied)
    io.stats.push(failure('EACCES'))
    await expect(withFileLock('target', async () => {})).rejects.toBe(denied)
    expect(io.attempts).toBe(1)
    expect(io.removals).toEqual([])
  })

  it('preserves missing-lock EPERM outside Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const denied = failure('EPERM')
    io.writes.push(denied)
    io.stats.push(failure('ENOENT'))
    await expect(withFileLock('target', async () => {})).rejects.toBe(denied)
    expect(io.attempts).toBe(1)
  })

  it('waits for EEXIST without deleting the other owner lock', async () => {
    io.writes.push(failure('EEXIST'), failure('EEXIST'))
    const operation = vi.fn(async () => {
      expect(io.removals).toEqual([])
      return 'owned'
    })
    const result = withFileLock('target', operation)
    await vi.runAllTimersAsync()
    expect(await result).toBe('owned')
    expect(io.attempts).toBe(3)
    expect(io.flags).toEqual(['wx', 'wx', 'wx'])
    expect(io.removals).toEqual(['target.lock'])
  })

  it('retains the deadline while a different owner holds the lock after a disappearance', async () => {
    io.writes.push(failure('EPERM'), failure('EEXIST'), failure('EEXIST'))
    io.stats.push(failure('ENOENT'))
    const operation = vi.fn(async () => {})
    const result = withFileLock('target', operation, { waitMs: 20 }).catch((error: unknown) => error)
    await vi.runAllTimersAsync()
    const error = await result
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('timed out waiting')
    expect(io.attempts).toBe(2)
    expect(operation).not.toHaveBeenCalled()
    expect(io.removals).toEqual([])
  })

  it('does not spend a missing-lock retry after the deadline', async () => {
    const denied = failure('EPERM')
    io.writes.push(denied)
    io.stats.push(failure('ENOENT'))
    await expect(withFileLock('target', async () => {}, { waitMs: 0 })).rejects.toBe(denied)
    expect(io.attempts).toBe(1)
    expect(io.removals).toEqual([])
  })
})
