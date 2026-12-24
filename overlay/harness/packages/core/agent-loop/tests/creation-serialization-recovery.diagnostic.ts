/** New-process reader and AgentLoop recovery of the preserved C-2 success samples. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { expect, it } from 'vitest'
import AgentLoop from '../src/index.ts'

const evidence = process.env['DSH_P1FC_EVIDENCE']
if (!evidence) throw new Error('DSH_P1FC_EVIDENCE is required; diagnostic data is retained')
function manifest(root: string): Record<string, string> {
  const entries: Record<string, string> = {}
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name)
      if (entry.isDirectory()) visit(file)
      else entries[relative(root, file).replaceAll('\\', '/')] = createHash('sha256').update(readFileSync(file)).digest('hex')
    }
  }
  visit(root)
  return Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)))
}
function errorInfo(error: unknown): unknown {
  return error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error
}
async function harness(root: string): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(Projections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Jsonl, { root, compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })
  return ctx
}

it.each(['c2-commit-first', 'c2-append-first', 'c2-close-during-publish'])('%s: new process reads and resumes every accepted event unchanged', async (name) => {
  const original = JSON.parse(readFileSync(join(evidence, `${name}-outcome.json`), 'utf8')) as { writerPid: number; root: string; id: string; expected: SessionEvent[]; barrierValid: boolean; committed: boolean }
  expect(original.barrierValid).toBe(true)
  expect(original.committed).toBe(true)
  expect(original.expected).toHaveLength(6)
  expect(process.pid).not.toBe(original.writerPid)
  const before = manifest(original.root)
  const readerCtx = new Context()
  let actual: readonly SessionEvent[] | undefined, readError: unknown
  await readerCtx.plugin(Jsonl, { root: original.root, compression: 'none' })
  try {
    const reader = await readerCtx.sessionPersistence.open(SessionId(original.id), 'read')
    try { actual = await reader.read() } finally { await reader.close() }
  } catch (error) { readError = error }
  finally { await readerCtx.fiber.dispose() }
  const copy = join(evidence, 'resume-copies', name)
  expect(existsSync(copy)).toBe(false)
  cpSync(original.root, copy, { recursive: true, errorOnExist: true, force: false })
  const copied = manifest(copy)
  expect(copied).toEqual(before)
  const ctx = await harness(copy)
  let resumed: readonly SessionEvent[] | undefined, resumeError: unknown, disposeError: unknown
  try {
    const handle = await ctx.agents.resume({ resumeSessionId: SessionId(original.id) })
    resumed = handle.agent.session.snapshotEvents()
    try { await handle.dispose() } catch (error) { disposeError = error }
  } catch (error) { resumeError = error }
  finally { await ctx.fiber.dispose() }
  const acceptedRecovered = resumed?.slice(0, original.expected.length)
  const tail = resumed?.slice(original.expected.length)
  const markerValid = tail?.length === 1 && tail[0]?.type === 'session/end-seed' && tail[0].seq === original.expected.length && isDeepStrictEqual(tail[0].data, {}) && Number.isFinite(tail[0].time)
  const originalAfter = manifest(original.root)
  const result = {
    writerPid: original.writerPid, readerPid: process.pid, root: original.root, copy, expected: original.expected, actual, resumed,
    readError: errorInfo(readError), resumeError: errorInfo(resumeError), disposeError: errorInfo(disposeError),
    readMatchesExpected: isDeepStrictEqual(actual, original.expected),
    resumedOriginalEventsMatchExpected: isDeepStrictEqual(acceptedRecovered, original.expected),
    markerValid, before, copied, originalAfter, originalUnchanged: isDeepStrictEqual(before, originalAfter), resumeAfter: manifest(copy),
  }
  writeFileSync(join(evidence, `${name}-recovery-outcome.json`), JSON.stringify(result, null, 2), { flag: 'wx' })
  expect.soft(readError).toBeUndefined()
  expect.soft(resumeError).toBeUndefined()
  expect.soft(disposeError).toBeUndefined()
  expect.soft(actual).toEqual(original.expected)
  expect.soft(acceptedRecovered).toEqual(original.expected)
  expect.soft(markerValid).toBe(true)
  expect.soft(originalAfter).toEqual(before)
})
