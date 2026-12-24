/** Diagnostic-only evidence and real-service assembly; no product implementation changes. */
import { Context } from '@deepseek-ai/cordis'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterAll } from 'vitest'
import { basename, dirname, join, resolve } from 'node:path'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import AgentLoop from '../src/index.ts'

const suppliedEvidence = process.env['DSH_P1FC_EVIDENCE']
export const evidence = suppliedEvidence ?? mkdtempSync(join(tmpdir(), 'dsh-c3-handoff-'))
afterAll(() => {
  if (suppliedEvidence !== undefined) return
  const target = resolve(evidence)
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('dsh-c3-handoff-')) throw new Error('invalid cleanup path')
  rmSync(target, { recursive: true, force: true })
})

export function trace(caseId: string, event: string, detail: Record<string, unknown> = {}): void {
  appendFileSync(join(evidence, `${caseId}.jsonl`), JSON.stringify({ time: new Date().toISOString(), monotonicNs: String(process.hrtime.bigint()), pid: process.pid, event, ...detail }) + '\n')
}

export function save(name: string, data: unknown): void {
  writeFileSync(join(evidence, `${name}.json`), JSON.stringify(data, null, 2), { flag: 'wx' })
}

export function errorInfo(error: unknown): unknown {
  return error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : String(error)
}

export async function harness(caseId: string, existingRoot?: string) {
  const root = existingRoot ?? join(evidence, 'data', caseId)
  mkdirSync(root, { recursive: true })
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(Projections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Jsonl, { root, compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })
  return { ctx, root }
}
