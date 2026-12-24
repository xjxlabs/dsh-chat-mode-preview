import { describe, expect, it } from 'vitest'
import { fixtureIdentity, realizeSeedFixture, type WebScaffold } from '../apps/web/tests/scaffold.ts'

/** Realization only reads the workspace path; no host is needed for these serialization checks. */
function realize(fixture: string, cwd: string): string {
  return realizeSeedFixture({ workspaceCwd: cwd } as WebScaffold, fixture, 'seed-session')
}

describe('web seed fixture path serialization', () => {
  it.each([
    '/tmp/plain-workspace',
    'C:\\Users\\fixture\\workspace',
    'C:\\temp\\new\\reports',
    '\\\\server\\share\\工作区',
    'C:\\工作区\\带 空格',
    '/tmp/quoted-"workspace"',
    '/tmp/line\nbreak\tworkspace',
  ])('round-trips the exact workspace path %j through header and nested values', (cwd) => {
    const fixture = [
      JSON.stringify({ type: 'session', id: '{{session:1}}', cwd: '{{cwd}}/workspace' }),
      JSON.stringify({ data: { path: '{{cwd}}/workspace/file.txt', nested: ['{{cwd}}/workspace'], untouched: 'quote " and slash \\ and newline\n' } }),
      '',
    ].join('\n')
    const realized = realize(fixture, cwd)
    const [header, event] = realized.trimEnd().split('\n').map(line => JSON.parse(line) as unknown)
    expect(header).toEqual({ type: 'session', id: 'seed-session', cwd })
    expect(event).toEqual({ data: { path: `${cwd}/file.txt`, nested: [cwd], untouched: 'quote " and slash \\ and newline\n' } })
    expect(realize(realized, cwd)).toBe(realized)
  })

  it('rebases an already JSON-escaped recorded Windows cwd', () => {
    const recorded = 'C:\\recorded\\workspace'
    const cwd = 'D:\\current\\工作区'
    const fixture = [JSON.stringify({ type: 'session', cwd: recorded }), JSON.stringify({ path: `${recorded}\\file.txt` }), ''].join('\n')
    const [header, event] = realize(fixture, cwd).trimEnd().split('\n').map(line => JSON.parse(line) as unknown)
    expect(header).toEqual({ type: 'session', cwd })
    expect(event).toEqual({ path: `${cwd}\\file.txt` })
  })

  it('retains the no-cwd header form and realizes event paths', () => {
    const cwd = 'C:\\Users\\fixture'
    const fixture = '{"type":"session","id":"{{sessionId}}"}\n{"path":"{{cwd}}/a.txt"}\n'
    const [header, event] = realize(fixture, cwd).trimEnd().split('\n').map(line => JSON.parse(line) as unknown)
    expect(header).toEqual({ type: 'session', id: 'seed-session' })
    expect(event).toEqual({ path: `${cwd}/a.txt` })
  })

  it('preserves POSIX fixture bytes, identities, line endings and unrelated paths', () => {
    const fixture = '{ "type": "session", "id": "{{sessionId}}", "cwd": "/recorded/workspace" }\r\n{"child":"{{session:2}}","message":"{{message:1}}","path":"/recorded/workspace/a.txt","other":"/elsewhere/a.txt"}\r\n'
    expect(realize(fixture, '/current/workspace')).toBe(
      '{ "type": "session", "id": "seed-session", "cwd": "/current/workspace" }\r\n'
      + `{"child":"seed-session-child-2","message":"${fixtureIdentity('message', 1)}","path":"/current/workspace/a.txt","other":"/elsewhere/a.txt"}\r\n`,
    )
  })

  it('keeps different workspace paths distinguishable', () => {
    const fixture = '{"type":"session","cwd":"{{cwd}}"}\n'
    const left = realize(fixture, 'C:\\one')
    const right = realize(fixture, 'C:\\two')
    expect(left).not.toBe(right)
    expect(JSON.parse(left) as unknown).toEqual({ type: 'session', cwd: 'C:\\one' })
    expect(JSON.parse(right) as unknown).toEqual({ type: 'session', cwd: 'C:\\two' })
  })

  it('continues to reject a malformed header rather than repairing fixture syntax', () => {
    expect(() => realize('{"type":"session","cwd":}\n', 'C:\\workspace')).toThrow(SyntaxError)
  })
})
