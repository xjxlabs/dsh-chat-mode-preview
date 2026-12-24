/** Isolated creation uses the real JSONL provider and independent readers. */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import JsonlSessionPersistence from '../src/index.ts'
import { meta } from '../../session-persistence/tests/contract.ts'

const contexts: Context[] = []
const roots: string[] = []

async function backend(root?: string) {
  const directory = root ?? await mkdtemp(join(tmpdir(), 'dsh-creation-'))
  if (root === undefined) roots.push(directory)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: directory, compression: 'none' })
  return { store: ctx.sessionPersistence, root: directory }
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

it('hides flushed provisional data from both instances and publishes once', async () => {
  const { store, root } = await backend()
  const reader = (await backend(root)).store
  const header = meta('isolated')
  const tx = await store.beginCreation(header)
  await tx.handle.flush()
  expect((await tx.stat())?.header).toEqual({ ...header, delegationDepth: 0 })
  for (const current of [store, reader]) {
    expect(await current.list()).toEqual([])
    expect(await current.stat(header.id)).toBeUndefined()
    await expect(current.open(header.id, 'read')).rejects.toThrow()
    await expect(current.open(header.id, 'write')).rejects.toThrow()
  }
  await Promise.all([tx.commit(), tx.commit()])
  expect(tx.committed).toBe(true)
  await tx.rollback()
  await tx.handle.close()
  for (const current of [store, reader, (await backend(root)).store]) {
    expect((await current.list()).map(item => item.header.id)).toEqual([header.id])
    const opened = await current.open(header.id, 'read')
    expect(await opened.read()).toEqual([])
    await opened.close()
  }
})

it('abort before commit and rollback leave no recoverable session', async () => {
  const { store, root } = await backend()
  const header = meta('cancelled')
  const tx = await store.beginCreation(header)
  await tx.handle.flush()
  await expect(tx.commit(AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
  await tx.rollback()
  expect(tx.committed).toBe(false)
  for (const current of [store, (await backend(root)).store]) {
    expect(await current.list()).toEqual([])
    await expect(current.open(header.id, 'read')).rejects.toThrow()
  }
})

it('late abort cannot undo an idempotent commit', async () => {
  const { store } = await backend()
  const tx = await store.beginCreation(meta('late'))
  const abort = new AbortController()
  await tx.commit(abort.signal)
  abort.abort()
  await tx.commit(abort.signal)
  expect(tx.committed).toBe(true)
  await tx.handle.close()
})

it('retains isolation after cleanup failure and restart', async () => {
  const { store, root } = await backend()
  const header = meta('cleanup-failed')
  const tx = await store.beginCreation(header)
  await tx.handle.flush()
  vi.spyOn(tx.handle, 'close').mockRejectedValueOnce(new Error('close failed'))
  await expect(tx.rollback()).rejects.toThrow('close failed')
  expect(tx.committed).toBe(false)
  for (const current of [store, (await backend(root)).store]) {
    expect(await current.list()).toEqual([])
    expect(await current.stat(header.id)).toBeUndefined()
    await expect(current.open(header.id, 'read')).rejects.toThrow()
  }
  await expect(tx.commit()).rejects.toThrow('rolled back')
})

it('independent creations publish distinct identities without implicit reuse', async () => {
  const { store } = await backend()
  const transactions = await Promise.all(['one', 'two', 'retry'].map(id => store.beginCreation(meta(id))))
  expect(await store.list()).toEqual([])
  await Promise.all(transactions.map(tx => tx.commit()))
  expect((await store.list()).map(item => item.header.id).sort()).toEqual(['one', 'retry', 'two'])
  await Promise.all(transactions.map(tx => tx.handle.close()))
})

it('rollback admitted first prevents a racing commit', async () => {
  const { store } = await backend()
  const tx = await store.beginCreation(meta('rollback-race'))
  const rollback = tx.rollback()
  await expect(tx.commit()).rejects.toThrow('rolled back')
  await rollback
  expect(tx.committed).toBe(false)
  expect(await store.list()).toEqual([])
})
