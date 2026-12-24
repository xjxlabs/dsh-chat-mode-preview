/** One event-handoff sample; subsequent recovery reads the saved data only. */
import type { Session } from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionCreationTransaction } from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-title'
import { expect, it, vi } from 'vitest'
import { errorInfo, harness, save, trace } from './c3-evidence.ts'

it('C-3: events accepted before, across and after commit persist in exact order', async () => {
  const caseId = 'c3-handoff', id = SessionId(caseId)
  const { ctx, root } = await harness(caseId)
  const verifyEntered = Promise.withResolvers<undefined>(), verifyRelease = Promise.withResolvers<undefined>()
  const commitEntered = Promise.withResolvers<undefined>(), commitRelease = Promise.withResolvers<undefined>()
  let session!: Session, transaction!: SessionCreationTransaction
  const publications: string[] = [], liveEvents: number[] = []
  ctx.on('session/created', () => { publications.push('session'); trace(caseId, 'session.created') })
  ctx.on('agent/created', () => { publications.push('agent'); trace(caseId, 'agent.created') })
  ctx.on('session/event', (_session, event) => { liveEvents.push(event.seq); trace(caseId, 'live.event', { seq: event.seq, type: event.type }) })
  const append = (title: string) => {
    const event = session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
    trace(caseId, 'event.accepted', { title, seq: event.seq, published: ctx.sessions.get(id) !== undefined })
  }
  const begin = ctx.sessionPersistence.beginCreation.bind(ctx.sessionPersistence)
  vi.spyOn(ctx.sessionPersistence, 'beginCreation').mockImplementation(async (...args) => {
    transaction = await begin(...args)
    const commit = transaction.commit.bind(transaction)
    vi.spyOn(transaction, 'commit').mockImplementation(async (signal) => {
      await commit(signal)
      trace(caseId, 'namespace.committed')
      commitEntered.resolve(undefined); await commitRelease.promise
      trace(caseId, 'commit.return')
    })
    return transaction
  })
  const creating = ctx.agents.create({
    sessionId: id,
    setup(agentCtx) { session = agentCtx.agent!.session; append('A-before-suffix') },
    durability: { async verify() {
      trace(caseId, 'verify.enter'); verifyEntered.resolve(undefined); await verifyRelease.promise; trace(caseId, 'verify.return')
    } },
  })
  // Attach rejection handling immediately; the original error is rethrown below.
  const settlement = creating.then(value => ({ value }), (error: unknown) => ({ error }))
  let flushError: unknown, disposeError: unknown, rootDisposeError: unknown
  try {
    await verifyEntered.promise
    expect(ctx.sessions.get(id)).toBeUndefined()
    append('B-during-verify'); verifyRelease.resolve(undefined)
    await commitEntered.promise
    expect(transaction.committed).toBe(true)
    expect(ctx.sessions.get(id)).toBeUndefined()
    append('C-committed-before-publish'); commitRelease.resolve(undefined)
    const result = await settlement
    if ('error' in result) throw result.error
    expect(ctx.sessions.get(id)).toBe(session)
    append('D-after-publish')
    const expected = session.snapshotEvents()
    save('c3-expected', { pid: process.pid, root, id, expected, publications, liveEvents })
    try { await ctx.sessions.flush(session); await ctx.sessionPersistence.flush(); await transaction.handle.flush(); trace(caseId, 'flush.done') }
    catch (error) { flushError = error; trace(caseId, 'flush.failed', { error: errorInfo(error) }) }
    // No corrective append or second snapshot drain. Dispose is cleanup of this
    // same failed sample, and its independent failure remains explicit.
    try { await result.value.dispose(); trace(caseId, 'agent.disposed') }
    catch (error) { disposeError = error; trace(caseId, 'agent.dispose.failed', { error: errorInfo(error) }) }
    save('c3-writer-outcome', { pid: process.pid, root, id, expected, publications, liveEvents, committed: transaction.committed, flushError: errorInfo(flushError), disposeError: errorInfo(disposeError) })
    expect(flushError).toBeUndefined()
    expect(disposeError).toBeUndefined()
    const reader = await ctx.sessionPersistence.open(id, 'read')
    expect(await reader.read()).toEqual(expected)
    await reader.close()
    expect(publications).toEqual(['session', 'agent'])
    expect(liveEvents).toEqual([3])
  } finally {
    verifyRelease.resolve(undefined); commitRelease.resolve(undefined)
    await settlement
    try { await ctx.fiber.dispose() }
    catch (error) { rootDisposeError = error; trace(caseId, 'root.dispose.failed', { error: errorInfo(error) }) }
    save('c3-cleanup', { rootDisposeError: errorInfo(rootDisposeError) })
    vi.restoreAllMocks()
    expect(rootDisposeError).toBeUndefined()
  }
})
