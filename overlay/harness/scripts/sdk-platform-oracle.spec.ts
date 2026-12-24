import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { platformPrompt, platformSchemas } from '../snapshots/sdk/platform-oracle.ts'
import { normalizeSessionSnapshots } from '@deepseek-ai/dsh-session-snapshot'

const fixture = JSON.parse(readFileSync(new URL('../snapshots/session/text-turn/tool-schemas.expected.json', import.meta.url), 'utf8')) as { initial: { name: string }[] }
interface PackageManifest {
  dependencies: Record<string, string>
  devDependencies?: Record<string, string>
}
interface FixtureEvent {
  type: string
  data?: { step?: number }
}

describe('explicit SDK platform oracles', () => {
  it('resolves the replay runtime through declared production dependencies of the opt-in bundle', () => {
    const location = new URL('../packages/bundle/sdk-replay/package.json', import.meta.url)
    const manifest = JSON.parse(readFileSync(location, 'utf8')) as PackageManifest
    const cli = JSON.parse(readFileSync(new URL('../apps/cli/package.json', import.meta.url), 'utf8')) as PackageManifest
    expect(manifest.dependencies).toEqual({
      '@deepseek-ai/dsh-llm-replay': 'workspace:^',
      '@deepseek-ai/dsh-subagent-dsh-sdk': 'workspace:^',
      '@deepseek-ai/dsh-tool-pwsh-persistent': 'workspace:^',
    })
    expect(manifest.devDependencies).toBeUndefined()
    expect(cli.dependencies).not.toHaveProperty('@deepseek-ai/dsh-sdk-replay')
    expect(cli.dependencies).not.toHaveProperty('@deepseek-ai/dsh-llm-replay')
    const require = createRequire(location)
    for (const name of Object.keys(manifest.dependencies)) {
      const entry = require.resolve(name)
      expect(entry.replaceAll('\\', '/')).toMatch(/\/lib\/index\.js$/u)
      expect(existsSync(entry)).toBe(true)
    }
  })

  it('keeps non-shell request configuration, editor behavior and persistence expectations shared exactly', () => {
    const load = (path: string): FixtureEvent[] => readFileSync(new URL(`../snapshots/sdk/${path}/session.jsonl`, import.meta.url), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line) as FixtureEvent)
    for (const scenario of ['bash-tool', 'max-tokens-continue', 'persistent-tools']) {
      const posix = load(scenario)
      const windows = load(`platforms/win32/${scenario}`)
      const shared = (rows: typeof posix) => rows.filter(row => ['session', 'permission/preset', 'sandbox/mode', 'approval/policy', 'request/header', 'request/context', 'turn/end'].includes(row.type))
      expect(shared(windows)).toEqual(shared(posix))
      if (scenario === 'persistent-tools') {
        const editor = (rows: typeof posix) => rows.filter(row => row.data?.step !== undefined && row.data.step >= 4 && row.data.step <= 6)
        expect(editor(windows)).toEqual(editor(posix))
      }
    }
  })
  it('preserves every non-shell schema exactly and retains the POSIX fixture', () => {
    expect(platformSchemas(fixture.initial, 'linux')).toEqual(fixture.initial)
    const win = platformSchemas(fixture.initial, 'win32') as { name: string }[]
    expect(win.filter(t => t.name !== 'pwsh')).toEqual(fixture.initial.filter(t => t.name !== 'bash'))
    expect(win.map(t => t.name)).not.toContain('bash')
    expect(win.filter(t => t.name === 'pwsh')).toHaveLength(1)
    const poisoned = [...win, { name: 'unexpected' }]
    expect(poisoned).not.toEqual(win)
  })

  it('changes only the predefined complete shell prompt section', () => {
    const shared = 'Shared instructions remain exact.\n\n'
    const posix = 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.'
    const win = readFileSync(new URL('../snapshots/sdk/platforms/win32/shell-prompt.txt', import.meta.url), 'utf8').trimEnd()
    expect(platformPrompt(shared + posix, 'win32')).toBe(shared + win)
    expect(platformPrompt(shared + posix, 'linux')).toBe(shared + posix)
  })

  it('tokens only the owned quoted cwd, without masking unrelated message text', () => {
    const cwd = String.raw`C:\owned\workspace`
    const make = (text: string) => [JSON.stringify({ type: 'session', version: 0, id: 'session-owned-oracle', cwd, createdAt: 0 }), JSON.stringify({ type: 'user/message', data: { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, id: 'message-owned-oracle' } })].join('\n') + '\n'
    const normalize = (text: string) => normalizeSessionSnapshots([make(text)], { cwd, cwdAliases: [JSON.stringify(cwd).slice(1, -1), cwd.replaceAll('\\', '/')], sessionIds: ['session-owned-oracle'] })
    expect(normalize(JSON.stringify(cwd))).toEqual(normalize('"{{cwd}}"'))
    expect(normalize(JSON.stringify(cwd) + ' altered')).not.toEqual(normalize('"{{cwd}}"'))
    expect(normalize(cwd.replaceAll('\\', '/') + '/note.txt')).toEqual(normalize('{{cwd}}/note.txt'))
    expect(normalize(cwd.replaceAll('\\', '/') + '-other/note.txt')).not.toEqual(normalize('{{cwd}}/note.txt'))
  })
})
