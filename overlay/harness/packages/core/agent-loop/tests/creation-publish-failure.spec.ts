/** A failed native creation publish never reaches live or durable discovery. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import Projections from '@deepseek-ai/dsh-session-projection'
import Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import type { SessionCreationTransaction } from '@deepseek-ai/dsh-session-persistence'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { afterAll, expect, it, vi } from 'vitest'
import AgentLoop from '../src/index.ts'

interface FailureProbe {
  root: string
  source: string
  destination: string
  attempts: number
  sourceExistedAtFailure: boolean
  sourceText: string
  error: Error & { code: string }
  trace: { event: string; detail: Record<string, unknown> }[]
}

const slot = vi.hoisted(() => ({ active: undefined as FailureProbe | undefined }))
vi.mock('../../../session/session-persistence-jsonl/src/win32.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../session/session-persistence-jsonl/src/win32.ts')>()
  return { ...actual, async publishNewFileWin32(source: string, destination: string) {
    const probe = slot.active
    if (probe && source.includes('.provisional') && !destination.includes('.provisional') && source.endsWith('.jsonl')) {
      probe.source = source
      probe.destination = destination
      probe.attempts++
      probe.sourceExistedAtFailure = existsSync(source)
      probe.sourceText = probe.sourceExistedAtFailure ? readFileSync(source, 'utf8') : ''
      mark('native.publish.fail', { source, destination, attempts: probe.attempts, sourceExisted: probe.sourceExistedAtFailure })
      throw probe.error
    }
    return actual.publishNewFileWin32(source, destination)
  } }
})

const retainedEvidence = process.env['DSH_P1FC_EVIDENCE']
const evidence = retainedEvidence ?? mkdtempSync(join(tmpdir(), 'dsh-c2-regression-'))
afterAll(() => { if (!retainedEvidence) rmSync(evidence, { recursive: true, force: true }) })

function mark(event: string, detail: Record<string, unknown> = {}): void {
  const probe = slot.active!
  const entry = { event, detail }
  probe.trace.push(entry)
  appendFileSync(join(evidence, 'c2-agent-publish-failure-trace.jsonl'), JSON.stringify({ ...entry, ordinal: probe.trace.length - 1, time: new Date().toISOString(), monotonicNs: String(process.hrtime.bigint()), pid: process.pid }) + '\n')
}

function errorInfo(error: unknown) {
  return error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : String(error)
}

function listFiles(root: string): string[] {
  const result: string[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else result.push(relative(root, path).replaceAll('\\', '/'))
    }
  }
  visit(root)
  return result.sort()
}

it.skipIf(process.platform !== 'win32')('C-2 native publish failure rejects Agent creation and rolls back only its isolated data', async () => {
  expect(process.platform).toBe('win32')
  expect(evidence).toBeTruthy()
  const root = join(evidence, 'data', 'c2-agent-publish-failure')
  expect(existsSync(root)).toBe(false)
  mkdirSync(root, { recursive: true })
  const ctx = new Context(), readerCtx = new Context()
  const probe: FailureProbe = {
    root, source: '', destination: '', attempts: 0, sourceExistedAtFailure: false, sourceText: '',
    error: Object.assign(new Error('injected native creation publish EIO'), { code: 'EIO' }), trace: [],
  }
  slot.active = probe
  let transaction: SessionCreationTransaction | undefined
  let sessionCreated = 0, agentCreated = 0, verificationCount = 0
  let outcomeSaved = false
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(Projections)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Jsonl, { root, compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.on('session/created', () => { sessionCreated++; mark('session.created') })
    ctx.on('agent/created', () => { agentCreated++; mark('agent.created') })
    const begin = ctx.sessionPersistence.beginCreation.bind(ctx.sessionPersistence)
    vi.spyOn(ctx.sessionPersistence, 'beginCreation').mockImplementation(async (...args) => {
      transaction = await begin(...args)
      mark('transaction.begin')
      return transaction
    })
    const id = SessionId('c2-agent-publish-failure')
    mark('agent.create.call')
    const result = await ctx.agents.create({
      sessionId: id,
      durability: { verify() {
        verificationCount++
        expect(ctx.sessions.get(id)).toBeUndefined()
        expect(ctx.agents.get(id)).toBeUndefined()
        mark('verify.hidden')
      } },
    }).then(handle => ({ status: 'fulfilled' as const, handle }), (error: unknown) => ({ status: 'rejected' as const, error }))
    mark('agent.create.settled', { status: result.status })
    // Keep an unexpected live handle owned even if the negative assertion fails.
    if (result.status === 'fulfilled') await result.handle.dispose()
    await readerCtx.plugin(Jsonl, { root, compression: 'none' })
    const local = await ctx.sessionPersistence.list()
    const independent = await readerCtx.sessionPersistence.list()
    const sourceExists = probe.source !== '' && existsSync(probe.source)
    const destinationExists = probe.destination !== '' && existsSync(probe.destination)
    const files = listFiles(root)
    const outcome = {
      pid: process.pid, root, id, verificationCount, publishAttempts: probe.attempts,
      source: probe.source, destination: probe.destination, sourceExistedAtFailure: probe.sourceExistedAtFailure,
      sourceText: probe.sourceText, sourceExists, destinationExists, committed: transaction?.committed,
      create: result.status === 'rejected' ? { status: result.status, error: errorInfo(result.error) } : { status: result.status },
      sessionCreated, agentCreated, sessionRegistered: ctx.sessions.get(id) !== undefined,
      agentRegistered: ctx.agents.get(id) !== undefined, local, independent, files, trace: probe.trace,
    }
    writeFileSync(join(evidence, 'c2-agent-publish-failure-outcome.json'), JSON.stringify(outcome, null, 2), { flag: 'wx' })
    outcomeSaved = true
    expect(result.status).toBe('rejected')
    if (result.status === 'rejected') expect(result.error).toBe(probe.error)
    expect(verificationCount).toBe(1)
    expect(probe.attempts).toBe(1)
    expect(probe.sourceExistedAtFailure).toBe(true)
    expect(probe.sourceText.trimEnd().split('\n')).toHaveLength(1)
    expect(JSON.parse(probe.sourceText)).toMatchObject({ id })
    expect(transaction).toBeDefined()
    expect(transaction!.committed).toBe(false)
    expect(sessionCreated).toBe(0)
    expect(agentCreated).toBe(0)
    expect(ctx.sessions.get(id)).toBeUndefined()
    expect(ctx.agents.get(id)).toBeUndefined()
    expect(local).toEqual([])
    expect(independent).toEqual([])
    for (const store of [ctx.sessionPersistence, readerCtx.sessionPersistence]) {
      expect(await store.stat(id)).toBeUndefined()
      await expect(store.open(id, 'read')).rejects.toThrow()
    }
    expect(sourceExists).toBe(false)
    expect(destinationExists).toBe(false)
    expect(files.filter(file => file.endsWith('.jsonl'))).toEqual([])
    await expect(transaction!.handle.append([])).rejects.toThrow(/closed handle/)
    await expect(transaction!.handle.flush()).rejects.toThrow(/closed handle/)
    await transaction!.handle.close()
    await transaction!.rollback()
    expect(probe.attempts).toBe(1)
  } finally {
    const cleanup = await Promise.allSettled([ctx.fiber.dispose(), readerCtx.fiber.dispose()])
    writeFileSync(join(evidence, outcomeSaved ? 'c2-agent-publish-failure-cleanup.json' : 'c2-agent-publish-failure-incomplete.json'), JSON.stringify({
      outcomeSaved, source: probe.source, destination: probe.destination, attempts: probe.attempts,
      committed: transaction?.committed, trace: probe.trace, files: listFiles(root),
      cleanup: cleanup.map(result => result.status === 'fulfilled' ? { status: result.status } : { status: result.status, error: errorInfo(result.reason) }),
    }, null, 2), { flag: 'wx' })
    vi.restoreAllMocks()
    slot.active = undefined
    for (const result of cleanup) if (result.status === 'rejected') throw result.reason
  }
})
