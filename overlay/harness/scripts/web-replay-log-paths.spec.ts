import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { normalizeSessionSnapshots } from '@deepseek-ai/dsh-session-snapshot'
import { normalizeWebReplaySession } from '../apps/web/tests/scaffold.ts'

const CWD = String.raw`C:\owned\workspace`
const context = (cwd: string) => ({ cwd, sessionIds: ['path-test-session'] })

/** The sandbox policy embeds a JSON string inside a text field of the JSONL event. */
function policyLog(cwd: string, quotedPath = JSON.stringify(cwd)): string {
  const text = `Files may be modified under the session workspace: ${quotedPath}. Other text stays exact.`
  return [
    JSON.stringify({ type: 'session', version: 0, id: 'path-test-session', cwd, createdAt: 0 }),
    JSON.stringify({
      type: 'user/message', data: {
        role: 'user', id: 'path-test-message', content: [{ type: 'text', text }],
        source: { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt', form: 'snapshot', sections: [{ name: 'sandbox:policy', text }] },
      },
    }),
    JSON.stringify({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }),
    '',
  ].join('\n')
}

const compare = (log: string, cwd = CWD): string => normalizeWebReplaySession(log, context(cwd))

describe('Web persisted replay path representations', () => {
  it('distinguishes raw cwd, JSON string spelling and the once-decoded JSONL text', () => {
    const encodedPath = JSON.stringify(CWD)
    expect(encodedPath).not.toBe(`"${CWD}"`)
    expect(JSON.parse(encodedPath)).toBe(CWD)
    const rawLog = policyLog(CWD)
    const row = JSON.parse(rawLog.split('\n')[1]!) as { data: { content: { text: string }[] } }
    expect(row.data.content[0]!.text).toContain(encodedPath)
    expect(row.data.content[0]!.text).not.toContain(CWD)
    expect(rawLog).toContain(JSON.stringify(row.data.content[0]!.text))
  })

  it.each([
    CWD,
    String.raw`D:\temp\new\reports`,
    String.raw`C:\工作区\带 空格`,
    String.raw`\\server\share\工作区`,
  ])('compares the exact JSON-quoted Windows cwd %s without changing the input', (cwd) => {
    const original = policyLog(cwd)
    const before = original
    const expected = policyLog('{{cwd}}')
    expect(compare(original, cwd)).toBe(compare(expected, '{{cwd}}'))
    expect(original).toBe(before)
    expect(compare(policyLog(cwd, `"${cwd}"`), cwd)).toBe(compare(expected, '{{cwd}}'))
    expect(compare(policyLog(cwd, JSON.stringify(JSON.parse(JSON.stringify(cwd)) as string)), cwd))
      .toBe(compare(expected, '{{cwd}}'))
  })

  it.each([
    String.raw`D:\owned\workspace`,
    String.raw`C:\other\workspace`,
    `${CWD}-other`,
    `${CWD}2`,
    `${CWD}.backup`,
    `prefix${CWD}`,
    String.raw`C:\owned\work`,
    String.raw`c:\owned\workspace`,
  ])('does not accept the different or prefix-sharing path %s', (other) => {
    expect(compare(policyLog(CWD, JSON.stringify(other))))
      .not.toBe(compare(policyLog('{{cwd}}'), '{{cwd}}'))
  })

  it('retains descendant names and extra text after the exact cwd', () => {
    expect(compare(policyLog(CWD, JSON.stringify(`${CWD}\\left.txt`))))
      .not.toBe(compare(policyLog(CWD, JSON.stringify(`${CWD}\\right.txt`))))
    expect(compare(policyLog(CWD, `${JSON.stringify(CWD)} changed`)))
      .not.toBe(compare(policyLog(CWD)))
  })

  it.each([
    '/tmp/owned/workspace', String.raw`/tmp/literal\workspace`, '/tmp/quoted-"workspace',
  ])('leaves existing POSIX comparison behavior unchanged for %s', (cwd) => {
    const log = policyLog(cwd)
    expect(compare(log, cwd)).toBe(normalizeSessionSnapshots([log], context(cwd))[0])
  })

  it('keeps the POSIX and Windows Shell fixtures as normalization fixed comparisons', () => {
    for (const name of ['fresh-round-trip', 'fresh-round-trip-windows']) {
      const log = readFileSync(new URL(`../snapshots/web/${name}/session.jsonl`, import.meta.url), 'utf8')
      const ctx = { cwd: '{{cwd}}', sessionIds: ['{{session:1}}'] }
      expect(normalizeWebReplaySession(log, ctx)).toBe(normalizeSessionSnapshots([log], ctx)[0])
    }
  })

  it.each([
    ['command', 'Write-Output OK', 'Write-Output WRONG'],
    ['tool name', 'pwsh', 'bash'],
    ['call id', 'call-original', 'call-unrelated'],
    ['output', 'OK\\r\\n', 'WRONG\\r\\n'],
    ['error flag', '"isError":false', '"isError":true'],
    ['completion', '"kind":"completed"', '"kind":"aborted"'],
    ['permission', 'workspace-write', 'danger-full-access'],
  ])('rejects a changed %s while normalizing only cwd', (_label, from, to) => {
    const rows = policyLog(CWD).trimEnd().split('\n')
    rows.splice(2, 0,
      JSON.stringify({ type: 'permission/preset', data: { preset: 'workspace-write' } }),
      JSON.stringify({ type: 'tool/call', data: { turn: 1, step: 1, callId: 'call-original', name: 'pwsh', arguments: '{"command":"Write-Output OK"}' } }),
      JSON.stringify({ type: 'tool/result', data: { turn: 1, step: 1, message: {
        role: 'user', id: 'tool-message', source: { kind: 'tool', callId: 'call-original' },
        content: [{ type: 'tool-result', toolCallId: 'call-original', content: [{ type: 'text', text: 'OK\r\n' }], isError: false }],
      } } }),
    )
    const log = rows.join('\n') + '\n'
    expect(log).toContain(from)
    expect(compare(log.replace(from, to))).not.toBe(compare(log))
  })

  it('rejects missing and extra events instead of selecting only matching fields', () => {
    const log = policyLog(CWD)
    const rows = log.trimEnd().split('\n')
    expect(compare(rows.slice(0, -1).join('\n') + '\n')).not.toBe(compare(log))
    expect(compare(log + rows[1]! + '\n')).not.toBe(compare(log))
  })

  it('rejects malformed JSON and leaves unrelated backslashes intact', () => {
    expect(() => compare(policyLog(CWD) + '{invalid json}\n')).toThrow()
    const log = policyLog(CWD, String.raw`"D:\\elsewhere\\file" and regex \\d+`)
    expect(compare(log)).toContain(String.raw`D:\\\\elsewhere\\\\file`)
    expect(compare(log.replace('elsewhere', 'elsewhere2'))).not.toBe(compare(log))
  })
})
