import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { deriveReplayScript, parseSessionLog } from '@deepseek-ai/dsh-llm-replay'
import { parseToolSchemasSnapshot } from '@deepseek-ai/dsh-session-snapshot'

const load = (scenario: string, file: string): string =>
  readFileSync(new URL(`../snapshots/web/${scenario}/${file}`, import.meta.url), 'utf8')
const posix = load('fresh-round-trip', 'session.jsonl')
const windows = load('fresh-round-trip-windows', 'session.jsonl')

/** List changed JSON leaves without dropping unchanged events or metadata. */
function differences(left: unknown, right: unknown, path = ''): string[] {
  if (JSON.stringify(left) === JSON.stringify(right)) return []
  if (left !== null && right !== null && typeof left === 'object' && typeof right === 'object') {
    const a = left as Record<string, unknown>
    const b = right as Record<string, unknown>
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .flatMap(key => differences(a[key], b[key], `${path}/${key}`))
  }
  return [path]
}

describe('fresh Web round-trip platform oracle', () => {
  it('changes only the declared shell inputs, prose and native stdout leaves', () => {
    const rows = (text: string): unknown[] => text.trimEnd().split(/\r?\n/).map(line => JSON.parse(line) as unknown)
    expect(differences(rows(posix), rows(windows))).toEqual([
      '/4/data/inserted/0/content/0/text', '/8/data/content/0/text', '/10/data/title',
      '/14/data/texts/8', '/16/data/name', '/16/data/args/7', '/17/data/chunk/block/text',
      '/18/data/chunk/block/name', '/18/data/chunk/block/arguments',
      '/21/data/message/content/0/text', '/21/data/message/content/1/name',
      '/21/data/message/content/1/arguments', '/22/data/name', '/22/data/arguments',
      '/23/data/message/content/0/content/0/text',
    ])
  })

  it.each([
    ['bash', 'echo WEB_E2E_OK', '\n', posix],
    ['pwsh', 'Write-Output WEB_E2E_OK', '\r\n', windows],
  ])('keeps %s streaming arguments, calls and expected results consistent', (shell, command, newline, fixture) => {
    const events = parseSessionLog(fixture)
    const calls = events.filter(event => event.type === 'tool/call')
    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.data.name).toBe(shell)
    expect(JSON.parse(call.data.arguments)).toEqual({ command, description: 'Echo the test string' })
    const scripts = deriveReplayScript(events)
    expect(scripts).toHaveLength(2)
    const script = scripts[0]!
    if (script.kind !== 'chunks') throw new Error('the first model response must stream a tool call')
    const blocks = script.chunks.flatMap(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call'
      ? [chunk.block] : [])
    expect(blocks).toEqual([{ type: 'tool-call', id: call.data.callId, name: shell, arguments: call.data.arguments }])
    const deltas = script.chunks.filter(chunk => chunk.type === 'tool-call-delta')
    expect(deltas).toHaveLength(27)
    expect(deltas.map(chunk => chunk.argumentsDelta).join('')).toBe(call.data.arguments)
    expect(deltas.map(chunk => chunk.id)).toEqual(Array.from({ length: 27 }, () => call.data.callId))
    expect(deltas.map(chunk => chunk.name)).toEqual(Array.from({ length: 27 }, () => shell))
    const results = events.filter(event => event.type === 'tool/result')
    expect(results).toHaveLength(1)
    expect(results[0]!.data.message.source.callId).toBe(call.data.callId)
    expect(results[0]!.data.message.content).toEqual([{
      type: 'tool-result', toolCallId: call.data.callId,
      content: [{ type: 'text', text: `WEB_E2E_OK${newline}` }], isError: false,
    }])
    expect(events.filter(event => event.type === 'turn/end').map(event => event.data))
      .toEqual([{ turn: 1, reason: { kind: 'completed' } }])
  })

  it('retains every non-shell schema and complete changed-header sequence', () => {
    const unix = parseToolSchemasSnapshot(load('fresh-round-trip', 'tool-schemas.expected.json'))
    const win = parseToolSchemasSnapshot(load('fresh-round-trip-windows', 'tool-schemas.expected.json'))
    const name = (schema: unknown): string => (schema as { name: string }).name
    expect(unix.initial.filter(schema => name(schema) === 'bash')).toHaveLength(1)
    expect(win.initial.filter(schema => name(schema) === 'pwsh')).toHaveLength(1)
    expect(win.initial.filter(schema => name(schema) !== 'pwsh'))
      .toEqual(unix.initial.filter(schema => name(schema) !== 'bash'))
    expect(win.changes).toEqual(unix.changes)
  })

  it('retains every prompt byte outside the complete owned shell section', () => {
    const unix = load('fresh-round-trip', 'system-prompt.expected.md')
    const win = load('fresh-round-trip-windows', 'system-prompt.expected.md')
    const bash = 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.'
    const pwsh = 'Non-zero exits are reported as `[exit code: N]` markers; investigate failures before moving on. '
      + 'On Windows a killed process settles as `[exit code: 1]` without a signal marker; '
      + 'treat a bare exit 1 after an interruption as a termination, not a command failure.'
    expect(unix.split(bash)).toHaveLength(2)
    expect(win).toBe(unix.replace(bash, pwsh))
    expect(load('fresh-round-trip-windows', 'web-context.expected.md'))
      .toBe(load('fresh-round-trip', 'web-context.expected.md'))
  })
})
