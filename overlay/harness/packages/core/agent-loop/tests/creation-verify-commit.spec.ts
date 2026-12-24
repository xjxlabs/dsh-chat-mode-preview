/** Cancellation is ordered against native commit admission, never treated as undoing publication. */
import { AgentCommittedError } from '@deepseek-ai/dsh-agent'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import type { SessionCreationTransaction } from '@deepseek-ai/dsh-session-persistence'
import { expect, it, vi } from 'vitest'
import { dataFiles, errorInfo, harness, save, trace } from './c1-evidence.ts'

const native = vi.hoisted(() => ({ held: undefined as (() => Promise<void>) | undefined }))
vi.mock('../../../session/session-persistence-jsonl/src/win32.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../session/session-persistence-jsonl/src/win32.ts')>()
  return { ...actual, async publishNewFileWin32(source: string, destination: string) {
    if (source.includes('.provisional') && !destination.includes('.provisional')) await native.held?.()
    await actual.publishNewFileWin32(source, destination)
  } }
})
function gate() { return Promise.withResolvers<undefined>() }
const cases = (['before-admission', 'native-admitted', 'committed'] as const).flatMap(point =>
  (['caller', 'factory'] as const).map(owner => ({ point, owner })))

it.skipIf(process.platform !== 'win32').each(cases)('$owner cancellation at $point retains the native outcome', async ({ point, owner }) => {
  const name = `c1-${point}-${owner}`, id = SessionId(name)
  const { ctx, root, loopEntry } = await harness(name)
  const entered = gate(), release = gate(), resourceDisposed = gate()
  const abort = new AbortController(), reason = new Error('controlled commit race cancellation')
  const counters = { verify: 0, commitEntered: 0, commitReturned: 0, rollback: 0, close: 0, closeDone: 0, resourceDisposals: 0 }
  const published: string[] = []
  const expected: SessionEvent[] = []
  let transaction!: SessionCreationTransaction
  const hold = async (): Promise<void> => { trace(name, `${point}.held`); entered.resolve(undefined); await release.promise }
  if (point === 'native-admitted') native.held = hold
  const begin = ctx.sessionPersistence.beginCreation.bind(ctx.sessionPersistence)
  vi.spyOn(ctx.sessionPersistence, 'beginCreation').mockImplementation(async (...args) => {
    transaction = await begin(...args)
    const commit = transaction.commit.bind(transaction), rollback = transaction.rollback.bind(transaction)
    const close = transaction.handle.close.bind(transaction.handle)
    vi.spyOn(transaction, 'commit').mockImplementation(async (signal) => {
      counters.commitEntered++
      if (point === 'before-admission') await hold()
      await commit(signal); counters.commitReturned++
      trace(name, 'K.observed', { committed: transaction.committed })
      if (point === 'committed') await hold()
    })
    vi.spyOn(transaction, 'rollback').mockImplementation(async () => { counters.rollback++; await rollback() })
    vi.spyOn(transaction.handle, 'close').mockImplementation(async () => { counters.close++; await close(); counters.closeDone++ })
    return transaction
  })
  ctx.on('session/created', () => { published.push('session') })
  ctx.on('agent/created', () => { published.push('agent') })
  let value: AgentHandle | undefined, error: unknown, state = 'pending'
  const creating = ctx.agents.create({ sessionId: id, signal: abort.signal,
    setup(c) {
      expected.push(c.agent!.session.append('session/title', { title: name, messageSeqs: [], source: { kind: 'user' } }))
      c.effect(() => () => { counters.resourceDisposals++; resourceDisposed.resolve(undefined) }, 'c1-commit-resource')
    },
    durability: { verify() { counters.verify++ } },
  })
  const settled = creating.then((h) => { value = h; state = 'fulfilled' }, (e: unknown) => { error = e; state = 'rejected' })
  let unload: Promise<void> = Promise.resolve()
  try {
    await entered.promise
    expect(published).toEqual([])
    expect(transaction.committed).toBe(point === 'committed')
    trace(name, 'cancel.requested')
    if (owner === 'caller') abort.abort(reason)
    else {
      unload = ctx.loader.remove(loopEntry)
      void unload.catch(() => {})
      // Scope disposal occurs after the lifecycle signal aborts. Do not wait for
      // close here: an already-admitted native operation still owns the Writer.
      await resourceDisposed.promise
    }
    release.resolve(undefined)
    await Promise.all([settled, unload])
    if (point === 'before-admission') {
      expect(state).toBe('rejected'); expect(transaction.committed).toBe(false)
      expect(counters.commitReturned).toBe(0); expect(counters.rollback).toBe(1)
      expect(published).toEqual([]); expect(dataFiles(root)).toEqual([])
    } else {
      expect(transaction.committed).toBe(true); expect(counters.commitReturned).toBe(1)
      expect(counters.rollback).toBe(0)
      if (owner === 'caller') {
        expect(state).toBe('fulfilled'); expect(published).toEqual(['session', 'agent'])
        await value!.dispose()
      } else {
        expect(state).toBe('rejected'); expect(error).toBeInstanceOf(AgentCommittedError)
        expect((error as AgentCommittedError).sessionId).toBe(id); expect(published).toEqual([])
      }
      const beforeRollback = dataFiles(root)
      await transaction.rollback()
      expect(dataFiles(root)).toEqual(beforeRollback)
      expect(beforeRollback).toHaveLength(1); expect(beforeRollback[0]).not.toContain('.provisional')
      const reader = await ctx.sessionPersistence.open(id, 'read')
      const actual = await reader.read(); await reader.close()
      expect(actual).toEqual(expected)
      save(`${name}-contents`, { root, expected, actual, committed: transaction.committed, files: beforeRollback })
    }
    expect(ctx.sessions.get(id)).toBeUndefined(); expect(ctx.agents.get(id)).toBeUndefined()
    expect(counters.resourceDisposals).toBe(1); expect(counters.close).toBe(1); expect(counters.closeDone).toBe(1)
    save(`${name}-outcome`, { state, error: errorInfo(error), counters, committed: transaction.committed, published, files: dataFiles(root) })
  } finally {
    release.resolve(undefined); await settled; await unload; await value?.dispose()
    native.held = undefined; await ctx.fiber.dispose(); vi.restoreAllMocks()
  }
})
