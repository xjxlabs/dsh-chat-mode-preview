/** Real Agent factory and JSONL creation with faults at the persistence seam. */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import Projections from '@deepseek-ai/dsh-session-projection'
import Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import AgentLoop from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []
async function harness(root?: string) {
  const directory = root ?? await mkdtemp(join(tmpdir(), 'dsh-agent-txn-'))
  if (root === undefined) roots.push(directory)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(Projections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Jsonl, { root: directory, compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })
  return { ctx, root: directory }
}
afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

it.each(['flush', 'stat', 'identity', 'abort'] as const)('keeps %s failure out of live and durable discovery', async (fault) => {
  const { ctx, root } = await harness()
  const id = SessionId(`failed-${fault}`)
  const abort = new AbortController()
  const begin = ctx.sessionPersistence.beginCreation.bind(ctx.sessionPersistence)
  vi.spyOn(ctx.sessionPersistence, 'beginCreation').mockImplementation(async (...args) => {
    const tx = await begin(...args)
    if (fault === 'flush') vi.spyOn(tx.handle, 'flush').mockRejectedValue(new Error('flush failed'))
    if (fault === 'stat') vi.spyOn(tx, 'stat').mockRejectedValue(new Error('stat failed'))
    if (fault === 'identity') {
      const stat = tx.stat.bind(tx)
      vi.spyOn(tx, 'stat').mockImplementation(async () => {
        const snapshot = await stat()
        return snapshot === undefined ? undefined : { ...snapshot, header: { ...snapshot.header, id: SessionId('wrong') } }
      })
    }
    return tx
  })
  await expect(ctx.agents.create({
    sessionId: id, signal: abort.signal,
    durability: { verify() { if (fault === 'abort') abort.abort(new Error('cancelled')) } },
  })).rejects.toThrow()
  expect(ctx.sessions.get(id)).toBeUndefined()
  expect(ctx.agents.get(id)).toBeUndefined()
  for (const current of [ctx, (await harness(root)).ctx]) {
    expect(await current.sessionPersistence.list()).toEqual([])
    await expect(current.agents.resume({ resumeSessionId: id })).rejects.toThrow()
  }
})

it('validates while hidden and ignores abort after the durable commit', async () => {
  const { ctx, root } = await harness()
  const id = SessionId('committed')
  const abort = new AbortController()
  const begin = ctx.sessionPersistence.beginCreation.bind(ctx.sessionPersistence)
  vi.spyOn(ctx.sessionPersistence, 'beginCreation').mockImplementation(async (...args) => {
    const tx = await begin(...args)
    const commit = tx.commit.bind(tx)
    vi.spyOn(tx, 'commit').mockImplementation(async (signal) => { await commit(signal); abort.abort() })
    return tx
  })
  const handle = await ctx.agents.create({
    sessionId: id, signal: abort.signal,
    durability: { async verify() {
      expect(ctx.sessions.get(id)).toBeUndefined()
      expect(ctx.agents.get(id)).toBeUndefined()
      expect(await ctx.sessionPersistence.list()).toEqual([])
    } },
  })
  expect(handle.agent.id).toBe(id)
  expect(ctx.sessions.get(id)).toBe(handle.agent.session)
  await handle.dispose()
  const recovered = await (await harness(root)).ctx.agents.resume({ resumeSessionId: id })
  expect(recovered.agent.id).toBe(id)
})

it('reports a committed identity when live publication fails', async () => {
  const { ctx, root } = await harness()
  const id = SessionId('publication-failed')
  const enter = vi.spyOn(ctx.sessions, 'enter').mockImplementationOnce(() => { throw new Error('publication failed') })
  await expect(ctx.agents.create({ sessionId: id, durability: { verify() {} } }))
    .rejects.toMatchObject({ sessionId: id, message: expect.stringContaining('committed') })
  enter.mockRestore()
  expect(ctx.agents.get(id)).toBeUndefined()
  expect((await ctx.sessionPersistence.stat(id))?.header.id).toBe(id)
  const recovered = await (await harness(root)).ctx.agents.resume({ resumeSessionId: id })
  expect(recovered.agent.id).toBe(id)
})
