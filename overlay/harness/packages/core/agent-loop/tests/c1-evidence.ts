/** Real Loader/JSONL fixtures with owned, retained evidence for verify lifecycle tests. */
import { Context } from '@deepseek-ai/cordis'
import { Loader } from '../../../../vendor/loader/src/index.ts'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { afterAll } from 'vitest'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import AgentLoop from '../src/index.ts'

const supplied = process.env['DSH_P1FC_EVIDENCE']
const evidence = supplied ?? mkdtempSync(join(tmpdir(), 'dsh-c1-verify-'))
afterAll(() => {
  if (supplied !== undefined) return
  const target = resolve(evidence)
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('dsh-c1-verify-')) throw new Error('invalid cleanup path')
  rmSync(target, { recursive: true, force: true })
})

export function trace(name: string, event: string, detail: Record<string, unknown> = {}): void {
  appendFileSync(join(evidence, `${name}.jsonl`), JSON.stringify({ time: new Date().toISOString(), monotonicNs: String(process.hrtime.bigint()), pid: process.pid, event, ...detail }) + '\n')
}
export function save(name: string, data: unknown): void {
  writeFileSync(join(evidence, `${name}.json`), JSON.stringify(data, null, 2), { flag: 'wx' })
}
export function errorInfo(error: unknown): unknown {
  return error instanceof Error
    ? { name: error.name, message: error.message, cause: error.cause instanceof Error ? error.cause.message : error.cause }
    : String(error)
}
export function dataFiles(root: string): string[] {
  const names: string[] = []
  const visit = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isSymbolicLink()) throw new Error('unexpected evidence link')
      if (e.isDirectory()) visit(p)
      else if (e.name.endsWith('.jsonl')) names.push(relative(root, p).replaceAll('\\', '/'))
    }
  }
  visit(root)
  return names.sort()
}
class TestLoader extends Loader {
  override write(): void { /* Configuration persistence alone is in-memory; entry teardown is real. */ }
}
export async function harness(name: string) {
  const root = join(evidence, 'data', name)
  mkdirSync(root, { recursive: true })
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(Projections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(Jsonl, { root, compression: 'none' })
  await ctx.plugin(TestLoader)
  ctx.loader.builtins['c1-loop'] = AgentLoop
  const loopEntry = await ctx.loader.create({ name: 'cordis:c1-loop', config: { agents: [] } })
  return { ctx, root, loopEntry }
}
