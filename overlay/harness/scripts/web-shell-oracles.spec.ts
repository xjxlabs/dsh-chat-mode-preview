import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deriveReplayScript, parseSessionLog } from '@deepseek-ai/dsh-llm-replay'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { parseToolSchemasSnapshot } from '@deepseek-ai/dsh-session-snapshot'
import { platformShellReplay } from '../apps/web/tests/shell-replay.ts'

const SCENARIOS = ['turn-tail-actions', 'ptc-round', 'minimal-preset', 'approval-composer', 'goal-multi-turn-actions'] as const
const load = (name: string, file = 'session.jsonl'): string =>
  readFileSync(new URL(`../snapshots/web/${name}/${file}`, import.meta.url), 'utf8')

/** Every streamed tool call must agree with its complete block and durable dispatch. */
function assertStreamingCalls(events: SessionEvent[]): void {
  const calls = events.filter(event => event.type === 'tool/call')
  const streamed: string[] = []
  for (const entry of deriveReplayScript(events)) {
    if (entry.kind !== 'chunks') continue
    for (const chunk of entry.chunks) {
      if (chunk.type !== 'block-end' || chunk.block.type !== 'tool-call') continue
      const block = chunk.block
      const call = calls.find(event => event.data.callId === block.id)
      expect(call, block.id).toBeDefined()
      expect(block.name).toBe(call!.data.name)
      expect(block.arguments).toBe(call!.data.arguments)
      expect(() => { JSON.parse(block.arguments) }).not.toThrow()
      const deltas = entry.chunks.flatMap(part => part.type === 'tool-call-delta' && part.index === chunk.index ? [part] : [])
      expect(deltas.length).toBeGreaterThan(0)
      expect(deltas.map(part => part.argumentsDelta).join('')).toBe(block.arguments)
      expect(deltas.map(part => part.id)).toEqual(deltas.map(() => block.id))
      expect(deltas.map(part => part.name)).toEqual(deltas.map(() => block.name))
      streamed.push(block.id)
    }
  }
  expect(streamed).toEqual(calls.map(event => event.data.callId))
}

describe('Windows Shell replay oracles', () => {
  it.each(SCENARIOS)('%s selects an isolated Windows directory and preserves POSIX modes', (name) => {
    const win = platformShellReplay(name, 'replay', 'win32')
    const unix = platformShellReplay(name, 'replay', 'linux')
    expect(win.directory).toBe(unix.directory.replace(name, `${name}-windows`))
    expect(win).toMatchObject({ shell: 'pwsh', label: 'Pwsh', newline: '\r\n', windows: true })
    expect(unix).toMatchObject({ shell: 'bash', label: 'Bash', newline: '\n', windows: false })
    for (const mode of ['record', 'refresh'] as const) {
      expect(() => platformShellReplay(name, mode, 'win32')).toThrow('record/refresh is forbidden')
      expect(platformShellReplay(name, mode, 'linux')).toEqual(unix)
    }
  })

  it.each(SCENARIOS)('%s retains all events, identities, permissions and completion data', (name) => {
    const unix = parseSessionLog(load(name))
    const win = parseSessionLog(load(`${name}-windows`))
    expect(win.map(event => event.type)).toEqual(unix.map(event => event.type))
    const envelopes = (text: string) => text.trimEnd().split('\n').map((line) => {
      const row = JSON.parse(line) as Record<string, unknown>
      return { seq: row.seq, time: row.time, sourceEventSeqs: row.sourceEventSeqs, surfaceOp: row.surfaceOp }
    })
    expect(envelopes(load(`${name}-windows`))).toEqual(envelopes(load(name)))
    const protectedEvents = (events: SessionEvent[]) => events.filter(event =>
      /^(permission\/|sandbox\/|approval\/|request\/|turn\/|step\/|goal\/)/.test(event.type)).map(event =>
      event.type === 'approval/asked' ? { ...event, data: { ...event.data, toolName: 'platform-shell' } } : event)
    expect(protectedEvents(win)).toEqual(protectedEvents(unix))
    expect(win.filter(event => event.type === 'tool/call').map(event => event.data.callId))
      .toEqual(unix.filter(event => event.type === 'tool/call').map(event => event.data.callId))
  })

  it.each(SCENARIOS)('%s streams valid arguments matching every durable tool call', (name) => {
    assertStreamingCalls(parseSessionLog(load(name)))
    assertStreamingCalls(parseSessionLog(load(`${name}-windows`)))
  })

  it.each(['name', 'arguments'] as const)('rejects inconsistent streamed %s', (field) => {
    const events = parseSessionLog(load('turn-tail-actions-windows'))
    const call = events.find(event => event.type === 'tool/call')
    if (call?.type !== 'tool/call') throw new Error('missing oracle tool call')
    call.data[field] = field === 'name' ? 'unregistered-tool' : '{"command":"Write-Output WRONG"}'
    expect(() => { assertStreamingCalls(events) }).toThrow()
  })

  it('pins the simple native output and persistent-shell result conventions', () => {
    for (const [name, command, output] of [
      ['turn-tail-actions', 'Write-Output alpha', 'alpha\r\n'],
      ['minimal-preset', 'Write-Output MINIMAL_BASH_CARD_OK', 'MINIMAL_BASH_CARD_OK'],
    ]) {
      const events = parseSessionLog(load(`${name}-windows`))
      const calls = events.filter(event => event.type === 'tool/call')
      expect(calls).toHaveLength(1)
      expect(calls[0]!.data.name).toBe('pwsh')
      expect((JSON.parse(calls[0]!.data.arguments) as { command: string }).command).toBe(command)
      const results = events.filter(event => event.type === 'tool/result')
      expect(results).toHaveLength(1)
      expect(results[0]!.data.message.content).toEqual([{
        type: 'tool-result', toolCallId: calls[0]!.data.callId,
        content: [{ type: 'text', text: output }], isError: false,
      }])
    }
  })

  it('keeps PTC sub-dispatches distinct and preserves the caught missing-file result', () => {
    const events = parseSessionLog(load('ptc-round-windows'))
    const dispatches = events.filter(event => event.type === 'tool/code-dispatch')
    expect(dispatches.map(event => event.data.name)).toEqual(['pwsh', 'read'])
    expect(dispatches.map(event => event.data.isError)).toEqual([false, true])
    expect(dispatches[0]!.data.content).toEqual([{ type: 'text', text: 'CODE_ROUND_OK\r\n' }])
    const result = events.find(event => event.type === 'tool/result')
    if (result?.type !== 'tool/result') throw new Error('missing PTC output')
    const content = result.data.message.content[0].content
    expect(JSON.parse(content.filter(block => block.type === 'text').map(block => block.text).join(''))).toEqual({
      bash: 'CODE_ROUND_OK', readError: { toolName: 'read', message: 'cannot read "{{cwd}}\\missing.txt": not found' },
    })
    expect(load('ptc-round-windows', 'tool-schemas.expected.json')).toBe(load('ptc-round', 'tool-schemas.expected.json'))
  })

  it('keeps the minimal editor schema and uses the configured persistent PowerShell description', () => {
    const unix = parseToolSchemasSnapshot(load('minimal-preset', 'tool-schemas.expected.json'))
    const win = parseToolSchemasSnapshot(load('minimal-preset-windows', 'tool-schemas.expected.json'))
    const schemaName = (schema: unknown) => (schema as { name: string }).name
    expect(win.initial.map(schemaName)).toEqual(['pwsh', 'str_replace_editor'])
    expect(win.initial.filter(schema => schemaName(schema) !== 'pwsh'))
      .toEqual(unix.initial.filter(schema => schemaName(schema) !== 'bash'))
    expect(load('minimal-preset-windows', 'system-prompt.expected.md')).toBe(load('minimal-preset', 'system-prompt.expected.md'))
  })

  it('preserves approval and the complete independent workspace bytes', () => {
    const dir = platformShellReplay('approval-composer', 'replay', 'win32').directory
    const expected = readFileSync(join(dir, 'workspace.expected/notes.txt'), 'utf8')
    expect(expected).toBe(load('approval-composer', 'workspace.expected/notes.txt'))
    const events = parseSessionLog(load('approval-composer-windows'))
    const call = events.find(event => event.type === 'tool/call')
    if (call?.type !== 'tool/call') throw new Error('missing approval call')
    expect(JSON.parse(call.data.arguments)).toEqual({
      command: "Set-Content -LiteralPath notes.txt -Value ('" + expected.slice(0, -1) + "' + \"`n\") -NoNewline",
      description: 'Write notes.txt with the specified text', sandbox_permissions: 'workspace-write',
      justification: 'Need to write the notes.txt file as requested by the user.',
    })
    expect(events.filter(event => event.type === 'approval/decided').map(event => event.data.outcome)).toEqual(['allowed-once'])
  })

  it('keeps Goal override calls consistent with the session and preserves its non-shell patches', () => {
    type Block = { type: string; id: string; name: string; arguments: string }
    type Override = { patches: { at: number; entry: { kind: string; chunks: { type: string; block?: Block }[] } }[] }
    const unix = JSON.parse(load('goal-multi-turn-actions', 'replay.override.json')) as Override
    const win = JSON.parse(load('goal-multi-turn-actions-windows', 'replay.override.json')) as Override
    expect(win.patches.map(patch => patch.at)).toEqual(unix.patches.map(patch => patch.at))
    const events = parseSessionLog(load('goal-multi-turn-actions-windows'))
    const calls = events.filter(event => event.type === 'tool/call')
    let nativeCalls = 0
    for (const patch of win.patches) {
      for (const chunk of patch.entry.chunks) {
        const block = chunk.block
        if (chunk.type !== 'block-end' || block?.type !== 'tool-call' || block.name !== 'pwsh') continue
        const call = calls.find(event => event.data.callId === block.id)
        expect(call?.data.arguments).toBe(block.arguments)
        nativeCalls++
      }
    }
    expect(nativeCalls).toBe(8)
    expect(win.patches.at(-1)).toEqual(unix.patches.at(-1))
    expect(events.filter(event => event.type === 'tool/call' && event.data.name === 'pwsh')).toHaveLength(8)
    const results = events.filter(event => event.type === 'tool/result')
    expect(results.filter(event => JSON.stringify(event.data.message.content).includes('[exit code: 127]'))).toHaveLength(1)
  })
})
