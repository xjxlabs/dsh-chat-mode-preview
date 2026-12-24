/** Deterministic creation event ownership at native publication and finite readiness. */
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import type { SessionCreationTransaction } from '@deepseek-ai/dsh-session-persistence'
import type Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { existsSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { errorInfo, harness, save, trace } from './c3-evidence.ts'

const native = vi.hoisted(() => ({ before: undefined as (() => Promise<void>) | undefined, source: '', destination: '' }))
vi.mock('../../../session/session-persistence-jsonl/src/win32.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../session/session-persistence-jsonl/src/win32.ts')>()
  return { ...actual, async publishNewFileWin32(source: string, destination: string) {
    if (source.includes('.provisional') && !destination.includes('.provisional') && source.endsWith('.jsonl')) {
      native.source = source; native.destination = destination
      await native.before?.()
    }
    await actual.publishNewFileWin32(source, destination)
  } }
})

function gate() { return Promise.withResolvers<undefined>() }
function append(session: Session, title: string): SessionEvent {
  return session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
}

it.skipIf(process.platform !== 'win32')('captures an event accepted while native commit owns the Writer', async () => {
  const name = 'c3-native-held', id = SessionId(name)
  const { ctx, root } = await harness(name)
  const entered = gate(), release = gate()
  let session!: Session
  const publications: string[] = []
  ctx.on('session/created', () => { publications.push('session') })
  ctx.on('agent/created', () => { publications.push('agent') })
  native.before = async () => { trace(name, 'native.held'); entered.resolve(undefined); await release.promise }
  const creating = ctx.agents.create({ sessionId: id,
    setup(c) { session = c.agent!.session; append(session, 'A-setup') },
    durability: { verify() { append(session, 'B-verify') } },
  })
  void creating.catch(() => {})
  try {
    await entered.promise
    append(session, 'C-native-held')
    expect(publications).toEqual([])
    expect(existsSync(native.source)).toBe(true)
    expect(existsSync(native.destination)).toBe(false)
    release.resolve(undefined)
    const handle = await creating
    append(session, 'D-live')
    const expected = session.snapshotEvents()
    await ctx.sessions.flush(session)
    await handle.dispose()
    const reader = await ctx.sessionPersistence.open(id, 'read')
    const actual = await reader.read(); await reader.close()
    save(`${name}-outcome`, { pid: process.pid, root, id, expected, actual, publications, stagingExists: existsSync(native.source) })
    expect(actual).toEqual(expected); expect(actual).toHaveLength(4)
    expect(publications).toEqual(['session', 'agent'])
    expect(existsSync(native.source)).toBe(false)
  } finally {
    release.resolve(undefined); await creating.catch(() => {})
    native.before = undefined; await ctx.fiber.dispose(); vi.restoreAllMocks()
  }
})

it.each([false, true])('finite readiness hands off a later held write; fail=%s', async (fail) => {
  const name = fail ? 'c3-late-write-failure' : 'c3-finite-readiness', id = SessionId(name)
  const { ctx, root } = await harness(name)
  const readiness = gate(), releaseReady = gate(), tail = gate(), releaseTail = gate()
  const fault = new Error('injected accepted tail write failure')
  let session!: Session, transaction!: SessionCreationTransaction
  let flushCalls = 0
  const live: number[] = []
  ctx.on('session/event', (_s, e) => { live.push(e.seq) })
  if (!fail) ctx.on('session/created', () => { append(session, 'D-announcement') })
  const backend = ctx.sessionPersistence as Jsonl
  const persist = backend.persistBatch.bind(backend)
  vi.spyOn(backend, 'persistBatch').mockImplementation(async (...args) => {
    if (args[1].some(e => e.type === 'session/title' && e.data.title === 'E-after-readiness-prefix')) {
      trace(name, 'tail.io.held'); tail.resolve(undefined); await releaseTail.promise
      if (fail) throw fault
    }
    return persist(...args)
  })
  const begin = backend.beginCreation.bind(backend)
  vi.spyOn(backend, 'beginCreation').mockImplementation(async (...args) => {
    transaction = await begin(...args)
    const flush = transaction.handle.flush.bind(transaction.handle)
    vi.spyOn(transaction.handle, 'flush').mockImplementation(async (options) => {
      const count = ++flushCalls
      await flush(options)
      if (count === 3) { trace(name, 'R.durable.held'); readiness.resolve(undefined); await releaseReady.promise }
    })
    const commit = transaction.commit.bind(transaction)
    vi.spyOn(transaction, 'commit').mockImplementation(async (signal) => {
      await commit(signal); append(session, 'C-after-K')
    })
    return transaction
  })
  const creating = ctx.agents.create({ sessionId: id,
    setup(c) { session = c.agent!.session; append(session, 'A-setup') },
    durability: { verify() { append(session, 'B-verify') } },
  })
  void creating.catch(() => {})
  try {
    await readiness.promise
    append(session, 'E-after-readiness-prefix')
    await tail.promise
    expect(ctx.sessions.get(id)).toBeUndefined()
    releaseReady.resolve(undefined)
    const handle = await creating
    trace(name, 'create.return.with.tail.held')
    expect(ctx.sessions.get(id)).toBe(session)
    expect(transaction.committed).toBe(true)
    const expected = session.snapshotEvents()
    releaseTail.resolve(undefined)
    if (fail) {
      await expect(ctx.sessionPersistence.flush()).rejects.toThrow()
      await expect(ctx.sessions.flush(session)).rejects.toThrow()
      await expect(transaction.handle.flush()).rejects.toBe(fault)
      await expect(handle.dispose()).rejects.toBe(fault)
      expect(transaction.committed).toBe(true)
      const reader = await backend.open(id, 'read')
      const actual = await reader.read(); await reader.close()
      save(`${name}-outcome`, { pid: process.pid, root, id, expected, actual, committed: transaction.committed, error: errorInfo(fault) })
      expect(actual).toEqual(expected.slice(0, 3))
    } else {
      await ctx.sessions.flush(session); await ctx.sessionPersistence.flush(); await handle.dispose()
      const reader = await backend.open(id, 'read')
      const actual = await reader.read(); await reader.close()
      save(`${name}-outcome`, { pid: process.pid, root, id, expected, actual, live })
      expect(actual).toEqual(expected); expect(actual).toHaveLength(5); expect(live).toEqual([4])
    }
  } finally {
    releaseReady.resolve(undefined); releaseTail.resolve(undefined); await creating.catch(() => {})
    await ctx.fiber.dispose(); vi.restoreAllMocks()
  }
})

it.each(['before-K', 'after-K'] as const)('a %s publication failure retains the correct event ownership', async (when) => {
  const name = `c3-publication-${when}`, id = SessionId(name)
  const { ctx, root } = await harness(name)
  const fault = new Error(`injected ${when} publication failure`)
  let session!: Session, transaction!: SessionCreationTransaction
  const publications: string[] = []
  ctx.on('session/created', () => { publications.push('session') })
  ctx.on('agent/created', () => { publications.push('agent') })
  const begin = ctx.sessionPersistence.beginCreation.bind(ctx.sessionPersistence)
  vi.spyOn(ctx.sessionPersistence, 'beginCreation').mockImplementation(async (...args) => {
    transaction = await begin(...args)
    const commit = transaction.commit.bind(transaction)
    vi.spyOn(transaction, 'commit').mockImplementation(async (signal) => {
      if (when === 'before-K') throw fault
      await commit(signal); append(session, 'C-after-K')
    })
    return transaction
  })
  if (when === 'after-K') vi.spyOn(ctx.sessions, 'enter').mockImplementation(() => { throw fault })
  try {
    await expect(ctx.agents.create({ sessionId: id,
      setup(c) { session = c.agent!.session; append(session, 'A-setup') },
      durability: { verify() { append(session, 'B-verify') } },
    })).rejects.toThrow(when === 'before-K' ? fault.message : /committed/)
    const expected = session.snapshotEvents()
    expect(publications).toEqual([])
    expect(ctx.sessions.get(id)).toBeUndefined(); expect(ctx.agents.get(id)).toBeUndefined()
    await transaction.rollback()
    if (when === 'before-K') {
      expect(transaction.committed).toBe(false)
      expect(await ctx.sessionPersistence.list()).toEqual([])
    } else {
      expect(transaction.committed).toBe(true)
      const reader = await ctx.sessionPersistence.open(id, 'read')
      const actual = await reader.read(); await reader.close()
      expect(actual).toEqual(expected); expect(actual).toHaveLength(3)
      save(`${name}-outcome`, { pid: process.pid, root, id, expected, actual, committed: transaction.committed })
    }
  } finally { await ctx.fiber.dispose(); vi.restoreAllMocks() }
})
