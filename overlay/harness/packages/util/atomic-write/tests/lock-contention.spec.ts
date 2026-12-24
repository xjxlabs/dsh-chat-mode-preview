import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { withFileLock } from '../src/index.ts'

it('serializes real concurrent read-modify-write operations without losing updates', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-lock-contention-'))
  const target = join(directory, 'counter')
  let active = 0
  let peak = 0
  const start = Promise.withResolvers<undefined>()
  const writers: Promise<void>[] = []
  try {
    await writeFile(target, '0')
    for (let i = 0; i < 12; i++) {
      writers.push((async () => {
        await start.promise
        await withFileLock(target, async () => {
          active++
          peak = Math.max(peak, active)
          try {
            const current = Number(await readFile(target, 'utf8'))
            await writeFile(target, String(current + 1))
          } finally {
            active--
          }
        })
      })())
    }
    start.resolve(undefined)
    await Promise.all(writers)
    expect(peak).toBe(1)
    expect(active).toBe(0)
    expect(await readFile(target, 'utf8')).toBe('12')
  } finally {
    start.resolve(undefined)
    await Promise.allSettled(writers)
    await rm(target, { force: true })
    // Each successful lock owner removes its own lock.
    await rmdir(directory)
  }
})
