import { describe, expect, it } from 'vitest'
import { captureStableAria } from '../apps/web/tests/scaffold.ts'

/** Exercise the capture boundary with already serialized, stable ARIA text. */
async function capture(snapshot: string, cwd: string): Promise<string> {
  const region = { ariaSnapshot: async () => snapshot }
  const page = { locator: () => ({ first: () => region }) } as unknown as Parameters<typeof captureStableAria>[0]
  return captureStableAria(page, 'main', cwd)
}

describe('web ARIA workspace path comparison', () => {
  it.each([
    ['/tmp/work-space', 'work-space'],
    ['C:\\Users\\fixture\\work-space', 'work-space'],
    ['C:/Users/fixture/work-space', 'work-space'],
    ['\\\\server\\share\\工作区', '工作区'],
    ['C:\\Users\\fixture\\work space', 'work space'],
    ['/tmp/quoted-"workspace"', 'quoted-"workspace"'],
    ['/tmp/literal\\name', 'literal\\name'],
  ])('tokenizes the exact path and title for %s', async (cwd, title) => {
    const snapshot = `- button ${JSON.stringify(cwd)}\n- text: ${title}\n- button ${JSON.stringify(title)}`
    expect(await capture(snapshot, cwd)).toBe('- button "{{cwd}}"\n- text: {{workspace}}\n- button "{{workspace}}"')
  })

  it('handles escaped ARIA labels and raw path text without changing suffixes', async () => {
    const cwd = 'C:\\Users\\fixture\\workspace'
    const escaped = JSON.stringify(cwd).slice(1, -1)
    const snapshot = `- 'cell "read → <path>${escaped}/nav-a.md</path>"'\n- text: ${cwd}/nav-b.md`
    expect(await capture(snapshot, cwd)).toBe('- \'cell "read → <path>{{cwd}}/nav-a.md</path>"\'\n- text: {{cwd}}/nav-b.md')
  })

  it('gives POSIX and Windows roots the same tokens for the same displayed relative path', async () => {
    const render = (cwd: string) => `- button ${JSON.stringify(cwd)}\n- text: ${JSON.stringify(cwd).slice(1, -1)}/.agents/skills/demo`
    expect(await capture(render('C:\\temp\\project'), 'C:\\temp\\project'))
      .toBe(await capture(render('/tmp/project'), '/tmp/project'))
  })

  it('retains file names, descendant separators, other roots and behavior differences', async () => {
    const cwd = 'C:\\temp\\project'
    const baseline = await capture(`- button ${JSON.stringify(`${cwd}/a.txt`)} [selected]`, cwd)
    for (const value of [`${cwd}/b.txt`, `${cwd}\\a.txt`, 'D:\\temp\\project/a.txt', 'C:\\other\\project/a.txt', 'c:\\temp\\project/a.txt', `${cwd}-other/a.txt`]) {
      expect(await capture(`- button ${JSON.stringify(value)} [selected]`, cwd)).not.toBe(baseline)
    }
    expect(await capture(`- button ${JSON.stringify(`${cwd}/a.txt`)} [disabled]`, cwd)).not.toBe(baseline)
  })

  it('preserves unrelated escapes and JSON payload syntax', async () => {
    const snapshot = '- text: "literal \\n and \\t and \\\\ elsewhere"\n- cell \'{"file_path":"nav-a.md"}\''
    expect(await capture(snapshot, 'C:\\temp\\project')).toBe(snapshot)
  })

  it('preserves existing POSIX output, age assertions and row order', async () => {
    const snapshot = '- treeitem "project 1min"\n- button "/tmp/project"\n- text: first\n- text: second'
    expect(await capture(snapshot, '/tmp/project')).toBe('- treeitem "{{workspace}} 1min"\n- button "{{cwd}}"\n- text: first\n- text: second')
  })
})
