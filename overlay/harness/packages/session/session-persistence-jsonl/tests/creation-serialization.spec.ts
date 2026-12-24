/** Deterministic native-I/O evidence for creation publication on the Writer chain. */
import { Context } from '@deepseek-ai/cordis'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionHandleClosedError } from '@deepseek-ai/dsh-session-persistence'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import Jsonl from '../src/index.ts'
import { meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'

type Gate = ReturnType<typeof newGate>
interface QueueProbe { enqueueChain(op: () => Promise<void>): Promise<void> }
interface Trace { ordinal: number; event: string; detail: Record<string, unknown> }
interface Operation { name: string; state: 'pending' | 'fulfilled' | 'rejected'; error?: unknown }
interface Probe {
  name: string
  root: string
  move: Gate
  open: Gate
  armed: boolean
  source: string
  destination: string
  openedPath: string
  label: string | undefined
  committed: () => boolean
  failPublication: Error | undefined
  events: Trace[]
  operations: Operation[]
  pending: Promise<unknown>[]
  contexts: Context[]
  barrierValid: boolean
}
const slot = vi.hoisted(() => ({ active: undefined as Probe | undefined }))
vi.mock('../src/win32.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/win32.ts')>()
  return { ...actual, async publishNewFileWin32(source: string, destination: string) {
    const p = slot.active
    if (p && source.startsWith(p.root) && source.includes('.provisional') && !destination.includes('.provisional') && source.endsWith('.jsonl')) {
      p.source = source; p.destination = destination; p.move.hits++
      mark(p, 'move.held', { source, destination, released: p.move.released })
      p.move.entered.resolve(undefined)
      await p.move.release.promise
      if (p.failPublication) {
        mark(p, 'move.injected-failure', { error: errorInfo(p.failPublication) })
        throw p.failPublication
      }
      mark(p, 'move.native.begin')
      try {
        await actual.publishNewFileWin32(source, destination)
        mark(p, 'move.native.done')
      } catch (error) {
        mark(p, 'move.native.error', { error: errorInfo(error) })
        throw error
      }
    } else await actual.publishNewFileWin32(source, destination)
  } }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, async open(...args: Parameters<typeof actual.open>) {
    const p = slot.active
    const path = String(args[0])
    // Observe BOTH namespaces: an append to the obsolete staging path must not escape the probe.
    if (p?.armed && path.startsWith(p.root) && path.endsWith('.jsonl') && args[1] === 'a') {
      p.openedPath = path; p.open.hits++
      mark(p, 'open.held', { path, committed: p.committed(), released: p.open.released })
      p.open.entered.resolve(undefined)
      await p.open.release.promise
      mark(p, 'open.native.begin', { path })
      const handle = await actual.open(...args)
      mark(p, 'open.native.done', { path })
      return handle
    }
    return actual.open(...args)
  } }
})
const suppliedEvidence = process.env['DSH_P1FC_EVIDENCE']
const temporaryPrefix = 'dsh-creation-serialization-'
const temporaryEvidence = suppliedEvidence === undefined ? mkdtempSync(join(tmpdir(), temporaryPrefix)) : undefined
const evidence = suppliedEvidence ?? temporaryEvidence!
afterAll(() => {
  if (temporaryEvidence === undefined) return
  const target = resolve(temporaryEvidence)
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith(temporaryPrefix)) {
    throw new Error(`refusing to clean unexpected temporary evidence path: ${target}`)
  }
  rmSync(target, { recursive: true, force: true })
})

function newGate() {
  return { entered: Promise.withResolvers<undefined>(), release: Promise.withResolvers<undefined>(), released: false, hits: 0 }
}
function errorInfo(error: unknown): unknown {
  return error instanceof Error
    ? { name: error.name, message: error.message, stack: error.stack, code: (error as NodeJS.ErrnoException).code }
    : error
}
function mark(p: Probe, event: string, detail: Record<string, unknown> = {}): void {
  const record = { ordinal: p.events.length, event, detail }
  p.events.push(record)
  appendFileSync(join(evidence, `${p.name}-trace.jsonl`), JSON.stringify({ ...record, pid: process.pid, time: new Date().toISOString(), monotonicNs: String(process.hrtime.bigint()) }) + '\n')
}
function save(p: Probe, suffix: string, value: unknown): void {
  writeFileSync(join(evidence, `${p.name}-${suffix}.json`), JSON.stringify(value, null, 2), { flag: 'wx' })
}
function release(p: Probe, which: 'move' | 'open', cleanup = false): void {
  const gate = p[which]
  if (!gate.released) {
    mark(p, `${which}.${cleanup ? 'cleanup-release' : 'release'}`)
    gate.released = true; gate.release.resolve(undefined)
  }
}
function files(root: string): { name: string; bytes: number; sha256: string; text: string }[] {
  const result: { name: string; bytes: number; sha256: string; text: string }[] = []
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name)
      if (entry.isDirectory()) visit(file)
      else {
        const bytes = readFileSync(file)
        result.push({ name: relative(root, file).replaceAll('\\', '/'), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), text: bytes.toString('utf8') })
      }
    }
  }
  visit(root)
  return result.sort((a, b) => a.name.localeCompare(b.name))
}
function invoke<T>(p: Probe, name: string, call: () => Promise<T>): Promise<T> {
  const operation: Operation = { name, state: 'pending' }
  p.operations.push(operation)
  mark(p, `${name}.call`)
  p.label = name
  let promise: Promise<T>
  try { promise = call() } finally { p.label = undefined }
  const observed = promise.then((value) => {
    operation.state = 'fulfilled'; mark(p, `${name}.return`); return value
  }, (error: unknown) => {
    operation.state = 'rejected'; operation.error = errorInfo(error)
    mark(p, `${name}.error`, { error: operation.error }); throw error
  })
  p.pending.push(observed)
  // The owning test awaits every operation; attach containment before another gate can suspend it.
  void observed.catch(() => {})
  return observed
}
function installQueueProbe(p: Probe, handle: unknown): void {
  const queue = handle as QueueProbe
  const original = queue.enqueueChain.bind(queue)
  vi.spyOn(queue, 'enqueueChain').mockImplementation((op) => {
    const label = p.label ?? 'unlabelled'
    mark(p, 'queue.admit', { label })
    return original(async () => {
      mark(p, 'queue.start', { label })
      try { await op(); mark(p, 'queue.end', { label, committed: p.committed() }) }
      catch (error) { mark(p, 'queue.error', { label, error: errorInfo(error) }); throw error }
    })
  })
}
function queueEvents(p: Probe, event: string): unknown[] {
  return p.events.filter(item => item.event === `queue.${event}`).map(item => item.detail.label)
}
function before(p: Probe, first: string, second: string): void {
  const a = p.events.findIndex(item => item.event === first)
  const b = p.events.findIndex(item => item.event === second)
  expect(a).toBeGreaterThanOrEqual(0); expect(b).toBeGreaterThan(a)
}
async function backend(p: Probe): Promise<Context> {
  const ctx = new Context(); p.contexts.push(ctx)
  await ctx.plugin(Jsonl, { root: p.root, compression: 'none' })
  return ctx
}
async function withProbe(name: string, body: (p: Probe) => Promise<void>): Promise<void> {
  expect(process.platform).toBe('win32')
  const root = join(evidence, 'data', name)
  expect(existsSync(root)).toBe(false)
  mkdirSync(root, { recursive: true })
  const p: Probe = { name, root, move: newGate(), open: newGate(), armed: false, source: '', destination: '', openedPath: '', label: undefined, committed: () => false, failPublication: undefined, events: [], operations: [], pending: [], contexts: [], barrierValid: false }
  slot.active = p
  try { await body(p) }
  finally {
    mark(p, 'cleanup.begin', { barrierValid: p.barrierValid })
    release(p, 'move', true); release(p, 'open', true)
    await Promise.allSettled(p.pending)
    const cleanup = await Promise.allSettled(p.contexts.map(ctx => ctx.fiber.dispose()))
    save(p, 'cleanup', { writerPid: process.pid, barrierValid: p.barrierValid, operations: p.operations, events: p.events, files: files(root), cleanup: cleanup.map(result => result.status === 'fulfilled' ? { status: result.status } : { status: result.status, error: errorInfo(result.reason) }) })
    vi.restoreAllMocks(); slot.active = undefined
    for (const item of cleanup) if (item.status === 'rejected') throw item.reason
  }
}
async function prepare(p: Probe, prefixLength = 2) {
  const ctx = await backend(p)
  const header = meta(p.name), expected = oneTurnLog()
  const tx = await ctx.sessionPersistence.beginCreation(header)
  p.committed = () => tx.committed
  await invoke(p, 'prefix.append', () => tx.handle.append(expected.slice(0, prefixLength)))
  const staged = files(p.root).filter(file => file.name.endsWith('.jsonl'))
  expect(staged).toHaveLength(1)
  expect(staged[0]!.name.startsWith('.provisional/')).toBe(true)
  p.source = join(p.root, staged[0]!.name)
  installQueueProbe(p, tx.handle)
  return { ctx, tx, header, expected }
}
async function readWithFreshBackend(p: Probe, expected: readonly SessionEvent[]) {
  const readerCtx = await backend(p)
  const reader = await readerCtx.sessionPersistence.open(meta(p.name).id, 'read')
  try {
    const actual = await reader.read()
    expect(actual).toEqual(expected)
    return actual
  } finally { await reader.close() }
}
function assertSinglePublishedLog(p: Probe): void {
  expect(existsSync(p.source)).toBe(false)
  const logs = files(p.root).filter(file => file.name.endsWith('.jsonl'))
  expect(logs).toHaveLength(1)
  expect(logs[0]!.name.startsWith('.provisional/')).toBe(false)
}

it.skipIf(process.platform !== 'win32')('commit holds the Writer chain until subsequent append resolves the published path', async () => {
  await withProbe('c2-commit-first', async (p) => {
    const { tx, header, expected } = await prepare(p)
    const committing = invoke(p, 'commit', () => tx.commit())
    await p.move.entered.promise
    p.armed = true
    const appending = invoke(p, 'append', () => tx.handle.append(expected.slice(2)))
    const flushing = invoke(p, 'flush', () => tx.handle.flush())
    expect(queueEvents(p, 'admit')).toEqual(['commit', 'append', 'flush'])
    expect(queueEvents(p, 'start')).toEqual(['commit'])
    expect(p.move.released).toBe(false); expect(p.open.hits).toBe(0)
    expect(existsSync(p.source)).toBe(true); expect(existsSync(p.destination)).toBe(false)
    save(p, 'move-held', { events: p.events, operations: p.operations, files: files(p.root) })
    mark(p, 'commit-owns-chain.proven')
    release(p, 'move')
    await p.open.entered.promise
    expect(p.openedPath).toBe(p.destination)
    expect(tx.committed).toBe(true)
    expect(existsSync(p.source)).toBe(false)
    expect(queueEvents(p, 'start')).toEqual(['commit', 'append'])
    expect(p.open.released).toBe(false)
    before(p, 'move.native.done', 'open.held')
    release(p, 'open')
    await Promise.all([committing, appending, flushing])
    expect(queueEvents(p, 'end')).toEqual(['commit', 'append', 'flush'])
    expect(p.open.hits).toBe(1); expect(p.move.hits).toBe(1)
    p.barrierValid = true; mark(p, 'barriers.valid')
    await invoke(p, 'close', () => tx.handle.close())
    const actual = await readWithFreshBackend(p, expected)
    assertSinglePublishedLog(p)
    save(p, 'outcome', { writerPid: process.pid, root: p.root, id: header.id, expected, actual, barrierValid: p.barrierValid, committed: tx.committed, operations: p.operations, events: p.events, files: files(p.root) })
  })
})

it.skipIf(process.platform !== 'win32')('commit waits for an already executing staging append before publishing its complete prefix', async () => {
  await withProbe('c2-append-first', async (p) => {
    const { tx, header, expected } = await prepare(p)
    p.armed = true
    const appending = invoke(p, 'append', () => tx.handle.append(expected.slice(2)))
    await p.open.entered.promise
    expect(p.openedPath).toBe(p.source)
    const committing = invoke(p, 'commit', () => tx.commit())
    const flushing = invoke(p, 'flush', () => tx.handle.flush())
    expect(queueEvents(p, 'admit')).toEqual(['append', 'commit', 'flush'])
    expect(queueEvents(p, 'start')).toEqual(['append'])
    expect(p.open.released).toBe(false); expect(p.move.hits).toBe(0)
    mark(p, 'append-owns-chain.proven')
    release(p, 'open')
    await p.move.entered.promise
    expect(p.move.released).toBe(false)
    expect(queueEvents(p, 'end')).toEqual(['append'])
    expect(queueEvents(p, 'start')).toEqual(['append', 'commit'])
    // Reading the physical staged log here proves completion before the native namespace operation.
    const stagedEvents = readFileSync(p.source, 'utf8').trimEnd().split('\n').slice(1).map(line => JSON.parse(line) as unknown)
    expect(stagedEvents).toEqual(expected)
    save(p, 'move-held', { events: p.events, operations: p.operations, files: files(p.root) })
    before(p, 'open.native.done', 'move.held')
    release(p, 'move')
    await Promise.all([appending, committing, flushing])
    expect(queueEvents(p, 'end')).toEqual(['append', 'commit', 'flush'])
    expect(p.open.hits).toBe(1); expect(p.move.hits).toBe(1)
    p.barrierValid = true; mark(p, 'barriers.valid')
    await invoke(p, 'close', () => tx.handle.close())
    const actual = await readWithFreshBackend(p, expected)
    assertSinglePublishedLog(p)
    save(p, 'outcome', { writerPid: process.pid, root: p.root, id: header.id, expected, actual, barrierValid: p.barrierValid, committed: tx.committed, operations: p.operations, events: p.events, files: files(p.root) })
  })
})

it.skipIf(process.platform !== 'win32')('an admitted native publish completes irreversibly across abort, close, and rollback', async () => {
  await withProbe('c2-close-during-publish', async (p) => {
    const { tx, header, expected } = await prepare(p, 6)
    const abort = new AbortController()
    const committing = invoke(p, 'commit', () => tx.commit(abort.signal))
    await p.move.entered.promise
    abort.abort(new Error('abort after native publication admission'))
    const closing = invoke(p, 'close', () => tx.handle.close())
    const rollingBack = invoke(p, 'rollback', () => tx.rollback())
    await expect(invoke(p, 'closed.append', () => tx.handle.append([]))).rejects.toBeInstanceOf(SessionHandleClosedError)
    await expect(invoke(p, 'closed.flush', () => tx.handle.flush())).rejects.toBeInstanceOf(SessionHandleClosedError)
    expect(p.operations.filter(op => ['commit', 'close', 'rollback'].includes(op.name)).map(op => op.state)).toEqual(['pending', 'pending', 'pending'])
    expect(p.move.released).toBe(false)
    mark(p, 'close-waits-for-publish.proven')
    release(p, 'move')
    await Promise.all([committing, closing, rollingBack])
    await invoke(p, 'commit.again', () => tx.commit(abort.signal))
    await invoke(p, 'rollback.again', () => tx.rollback())
    expect(tx.committed).toBe(true); expect(p.move.hits).toBe(1)
    p.barrierValid = true
    const actual = await readWithFreshBackend(p, expected)
    assertSinglePublishedLog(p)
    save(p, 'outcome', { writerPid: process.pid, root: p.root, id: header.id, expected, actual, barrierValid: p.barrierValid, committed: tx.committed, operations: p.operations, events: p.events, files: files(p.root) })
  })
})

it.skipIf(process.platform !== 'win32')('close rejects a queued commit before native publication and waits for the active append', async () => {
  await withProbe('c2-close-before-publish', async (p) => {
    const { tx, expected } = await prepare(p)
    p.armed = true
    const appending = invoke(p, 'append', () => tx.handle.append(expected.slice(2)))
    await p.open.entered.promise
    const committing = invoke(p, 'commit', () => tx.commit())
    const closing = invoke(p, 'close', () => tx.handle.close())
    expect(queueEvents(p, 'admit')).toEqual(['append', 'commit'])
    expect(queueEvents(p, 'start')).toEqual(['append'])
    expect(p.operations.filter(op => ['append', 'commit', 'close'].includes(op.name)).map(op => op.state)).toEqual(['pending', 'pending', 'pending'])
    expect(p.open.released).toBe(false)
    mark(p, 'close-precedes-commit-execution.proven')
    release(p, 'open')
    await appending
    await expect(committing).rejects.toBeInstanceOf(SessionHandleClosedError)
    await closing
    expect(tx.committed).toBe(false); expect(p.move.hits).toBe(0)
    expect(readFileSync(p.source, 'utf8').trimEnd().split('\n').slice(1).map(line => JSON.parse(line) as unknown)).toEqual(expected)
    save(p, 'before-rollback', { operations: p.operations, files: files(p.root) })
    await invoke(p, 'rollback', () => tx.rollback())
    expect(files(p.root).filter(file => file.name.endsWith('.jsonl'))).toEqual([])
    expect(await (await backend(p)).sessionPersistence.list()).toEqual([])
    p.barrierValid = true
    save(p, 'outcome', { writerPid: process.pid, root: p.root, expected, barrierValid: p.barrierValid, committed: tx.committed, operations: p.operations, events: p.events, files: files(p.root) })
  })
})

it.skipIf(process.platform !== 'win32')('a pre-publication failure leaves subsequent writes isolated until explicit rollback', async () => {
  await withProbe('c2-publish-failure', async (p) => {
    const { tx, expected } = await prepare(p)
    p.failPublication = new Error('injected before native publish')
    const committing = invoke(p, 'commit', () => tx.commit())
    await p.move.entered.promise
    p.armed = true
    const appending = invoke(p, 'append', () => tx.handle.append(expected.slice(2)))
    const flushing = invoke(p, 'flush', () => tx.handle.flush())
    expect(queueEvents(p, 'admit')).toEqual(['commit', 'append', 'flush'])
    expect(queueEvents(p, 'start')).toEqual(['commit'])
    release(p, 'move')
    await expect(committing).rejects.toBe(p.failPublication)
    await p.open.entered.promise
    expect(p.openedPath).toBe(p.source); expect(tx.committed).toBe(false)
    expect(existsSync(p.destination)).toBe(false)
    release(p, 'open')
    await Promise.all([appending, flushing])
    await expect(invoke(p, 'commit.again', () => tx.commit())).rejects.toBe(p.failPublication)
    expect(p.move.hits).toBe(1)
    expect(readFileSync(p.source, 'utf8').trimEnd().split('\n').slice(1).map(line => JSON.parse(line) as unknown)).toEqual(expected)
    expect(await (await backend(p)).sessionPersistence.list()).toEqual([])
    save(p, 'before-rollback', { operations: p.operations, files: files(p.root) })
    await invoke(p, 'close', () => tx.handle.close())
    await invoke(p, 'rollback', () => tx.rollback())
    expect(files(p.root).filter(file => file.name.endsWith('.jsonl'))).toEqual([])
    p.barrierValid = true
    save(p, 'outcome', { writerPid: process.pid, root: p.root, expected, barrierValid: p.barrierValid, committed: tx.committed, operations: p.operations, events: p.events, files: files(p.root) })
  })
})

it.skipIf(process.platform !== 'win32')('native EEXIST and rollback preserve the independently committed competing file byte for byte', async () => {
  await withProbe('c2-competing-publish', async (p) => {
    const { tx, header, expected } = await prepare(p, 6)
    const competitor = await backend(p)
    const winner = await competitor.sessionPersistence.create(header)
    const winnerEvents = expected.map(event => ({ ...event, time: event.time + 100 }))
    await winner.append(winnerEvents); await winner.flush(); await winner.close()
    const winnerBefore = files(p.root).filter(file => file.name.endsWith('.jsonl') && !file.name.startsWith('.provisional/'))
    expect(winnerBefore).toHaveLength(1)
    const committing = invoke(p, 'commit', () => tx.commit())
    await p.move.entered.promise
    expect(existsSync(p.destination)).toBe(true)
    release(p, 'move')
    await expect(committing).rejects.toMatchObject({ code: 'EEXIST' })
    expect(tx.committed).toBe(false)
    await invoke(p, 'rollback', () => tx.rollback())
    const after = files(p.root).filter(file => file.name.endsWith('.jsonl'))
    expect(after).toEqual(winnerBefore)
    const actual = await readWithFreshBackend(p, winnerEvents)
    expect(p.move.hits).toBe(1); expect(existsSync(p.source)).toBe(false)
    p.barrierValid = true
    save(p, 'outcome', { writerPid: process.pid, root: p.root, id: header.id, expected: winnerEvents, actual, barrierValid: p.barrierValid, committed: tx.committed, winnerBefore, operations: p.operations, events: p.events, files: files(p.root) })
  })
})
