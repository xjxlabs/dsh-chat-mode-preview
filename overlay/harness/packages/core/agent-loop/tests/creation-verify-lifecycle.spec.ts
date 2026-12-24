/** Creation and real Loader removal settle independently of a read-only verify promise. */
import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionCreationTransaction } from '@deepseek-ai/dsh-session-persistence'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { dataFiles, errorInfo, harness, save, trace } from './c1-evidence.ts'

type Mode = 'normal' | 'cancel' | 'owner-unload' | 'factory-unload'
type Probe = Awaited<ReturnType<typeof createProbe>>
const active: Probe[] = []
function gate() { return Promise.withResolvers<undefined>() }

async function createProbe(name: string, mode: Mode, beforeVerify: boolean, reentrant: boolean) {
  const { ctx, root, loopEntry } = await harness(name)
  const id = SessionId(name), entered = gate(), verify = gate(), statEntered = gate(), statRelease = gate()
  const abort = new AbortController(), reason = new Error('controlled caller cancellation')
  const counters = { verifyStarted: 0, verifyFinished: 0, commitEntered: 0, committed: 0,
    rollback: 0, closeEntered: 0, closeFinished: 0, resources: 0, resourceDisposals: 0 }
  const published: string[] = []
  let transaction!: SessionCreationTransaction
  const begin = ctx.sessionPersistence.beginCreation.bind(ctx.sessionPersistence)
  vi.spyOn(ctx.sessionPersistence, 'beginCreation').mockImplementation(async (...args) => {
    transaction = await begin(...args)
    const commit = transaction.commit.bind(transaction), rollback = transaction.rollback.bind(transaction)
    const close = transaction.handle.close.bind(transaction.handle)
    vi.spyOn(transaction, 'commit').mockImplementation(async (...a) => { counters.commitEntered++; await commit(...a); counters.committed++ })
    vi.spyOn(transaction, 'rollback').mockImplementation(async () => { counters.rollback++; await rollback() })
    vi.spyOn(transaction.handle, 'close').mockImplementation(async () => { counters.closeEntered++; await close(); counters.closeFinished++ })
    if (beforeVerify) {
      const stat = transaction.stat.bind(transaction)
      vi.spyOn(transaction, 'stat').mockImplementation(async () => {
        const result = await stat(); statEntered.resolve(undefined); await statRelease.promise; return result
      })
    }
    return transaction
  })
  ctx.on('session/created', () => { published.push('session') })
  ctx.on('agent/created', () => { published.push('agent') })
  let state: 'pending' | 'fulfilled' | 'rejected' = 'pending'
  let value: AgentHandle | undefined, error: unknown
  let settled!: Promise<void>
  const create = (owner: Context): void => {
    const creating = owner.agents.create({ sessionId: id, signal: abort.signal,
      setup(c) { c.effect(() => { counters.resources++; return () => { counters.resources--; counters.resourceDisposals++ } }, 'c1-owned-resource') },
      durability: { async verify() {
        counters.verifyStarted++; trace(name, 'verify.enter'); entered.resolve(undefined)
        if (reentrant) abort.abort(reason)
        try { await verify.promise } finally { counters.verifyFinished++; trace(name, 'verify.finish') }
      } },
    })
    settled = creating.then((handle) => { state = 'fulfilled'; value = handle; trace(name, 'create.fulfilled') }, (e: unknown) => { state = 'rejected'; error = e; trace(name, 'create.rejected', { error: errorInfo(e) }) })
  }
  let ownerEntry: string | undefined
  if (mode === 'owner-unload') {
    ctx.loader.builtins['c1-owner'] = { name: 'c1-owner', inject: ['agents'], apply: create }
    ownerEntry = await ctx.loader.create({ name: 'cordis:c1-owner' })
  } else create(ctx)
  let unload: Promise<void> = Promise.resolve(), unloadFinished = false
  const p = { name, mode, ctx, root, id, entered, verify, statEntered, statRelease, counters, published, reason,
    get state() { return state }, get value() { return value }, get error() { return error },
    get settled() { return settled }, get unload() { return unload }, get transaction() { return transaction },
    get unloadFinished() { return unloadFinished },
    stop() {
      trace(name, 'stop.requested', { mode })
      if (mode === 'cancel' || mode === 'normal') abort.abort(reason)
      else {
        unload = ctx.loader.remove(mode === 'owner-unload' ? ownerEntry! : loopEntry).then(() => { unloadFinished = true; trace(name, 'loader.remove.done') })
        void unload.catch(() => {})
      }
    },
  }
  return p
}

async function startProbe(name: string, mode: Mode, beforeVerify = false, reentrant = false) {
  const p = await createProbe(name, mode, beforeVerify, reentrant)
  active.push(p)
  await (beforeVerify ? p.statEntered.promise : p.entered.promise)
  return p
}

afterEach(async () => {
  // Failed tests may release their own gates for cleanup. Success assertions and
  // evidence are captured before this fallback; never-return cases stay pending.
  for (const p of active.splice(0)) {
    p.statRelease.resolve(undefined)
    if (p.state === 'pending') { p.stop(); p.verify.resolve(undefined) }
    await p.settled; await p.unload
    await p.value?.dispose(); await p.ctx.fiber.dispose()
    expect(p.counters.resources).toBe(0)
    expect(p.counters.resourceDisposals).toBe(1)
    expect(p.counters.closeEntered).toBe(1)
    expect(p.counters.closeFinished).toBe(1)
    save(`${p.name}-cleanup`, { counters: p.counters, files: dataFiles(p.root) })
  }
  vi.restoreAllMocks()
})

it('normal released verify commits once and disposes its resources once', async () => {
  const p = await startProbe('c1-normal', 'normal')
  expect(p.ctx.sessions.get(p.id)).toBeUndefined()
  expect(await p.ctx.sessionPersistence.list()).toEqual([])
  p.verify.resolve(undefined); await p.settled
  expect(p.state).toBe('fulfilled'); expect(p.counters.commitEntered).toBe(1)
  expect(p.counters.committed).toBe(1); expect(p.published).toEqual(['session', 'agent'])
  await p.value!.dispose(); await p.value!.dispose()
  save(`${p.name}-outcome`, { state: p.state, counters: p.counters, published: p.published })
})

const cases = (['cancel', 'owner-unload', 'factory-unload'] as const).flatMap(mode =>
  (['never', 'resolve', 'reject'] as const).map(late => ({ mode, late })))
it.each(cases)('$mode settles before verify with late=$late', async ({ mode, late }) => {
  const p = await startProbe(`c1-${mode}-${late}`, mode)
  p.stop()
  await Promise.all([p.settled, p.unload])
  expect(p.state).toBe('rejected'); expect(p.counters.verifyFinished).toBe(0)
  expect(p.counters.commitEntered).toBe(0); expect(p.counters.rollback).toBe(1)
  expect(p.counters.closeFinished).toBe(1); expect(p.counters.resources).toBe(0)
  expect(p.counters.resourceDisposals).toBe(1); expect(p.published).toEqual([])
  expect(p.ctx.sessions.get(p.id)).toBeUndefined(); expect(p.ctx.agents.get(p.id)).toBeUndefined()
  expect(await p.ctx.sessionPersistence.list()).toEqual([]); expect(dataFiles(p.root)).toEqual([])
  if (mode === 'cancel') expect(p.error).toBe(p.reason)
  else expect(p.unloadFinished).toBe(true)
  const beforeLate = { ...p.counters }
  trace(p.name, 'safe.settlement.with.verify.pending', { counters: beforeLate })
  if (late === 'resolve') p.verify.resolve(undefined)
  if (late === 'reject') p.verify.reject(new Error('controlled late verify rejection'))
  // A real event-loop turn lets late promise reactions and unhandled-rejection
  // reporting run; it is not a timed sleep or a liveness success criterion.
  await nextTurn()
  expect(p.counters).toEqual({ ...beforeLate, verifyFinished: late === 'never' ? 0 : 1 })
  expect(p.published).toEqual([]); expect(dataFiles(p.root)).toEqual([])
  save(`${p.name}-outcome`, { state: p.state, error: errorInfo(p.error), unloadFinished: p.unloadFinished, beforeLate, afterLate: p.counters, published: p.published, files: dataFiles(p.root), late })
})

it('cancellation before stat returns does not start verify', async () => {
  const p = await startProbe('c1-before-verify', 'cancel', true)
  p.stop(); p.statRelease.resolve(undefined); await p.settled
  expect(p.state).toBe('rejected'); expect(p.error).toBe(p.reason)
  expect(p.counters.verifyStarted).toBe(0); expect(p.counters.commitEntered).toBe(0)
  expect(p.counters.rollback).toBe(1); expect(dataFiles(p.root)).toEqual([])
  save(`${p.name}-outcome`, { counters: p.counters, error: errorInfo(p.error) })
})

it('reentrant cancellation inside verify contains a later rejection', async () => {
  const p = await startProbe('c1-reentrant-verify', 'cancel', false, true)
  await p.settled
  expect(p.error).toBe(p.reason); expect(p.counters.verifyFinished).toBe(0)
  expect(p.counters.commitEntered).toBe(0); expect(p.counters.closeFinished).toBe(1)
  p.verify.reject(new Error('reentrant late rejection')); await nextTurn()
  expect(p.counters.verifyFinished).toBe(1); expect(p.published).toEqual([])
  save(`${p.name}-outcome`, { counters: p.counters, error: errorInfo(p.error) })
})
