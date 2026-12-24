import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pnpmCliInvocation, pnpmInvocation } from './pnpm-invocation.ts'

describe('pnpm invocation', () => {
  it.each([
    '/tools/pnpm.js',
    '/tools/pnpm.cjs',
    '/tools/pnpm.mjs',
    '/tools/PNPM.CJS',
    '/tools/with spaces/工具/$pnpm;.mjs',
  ])('runs the JavaScript entrypoint %j through Node', (entrypoint) => {
    expect(pnpmInvocation(['run', 'build'], { npm_execpath: entrypoint })).toEqual({
      command: process.execPath,
      args: [entrypoint, 'run', 'build'],
    })
  })

  it.each([
    '/tools/pnpm',
    '/tools/with spaces/$pnpm;',
    String.raw`C:\Program Files\工具\$pnpm;\pnpm.exe`,
  ])('runs the executable entrypoint %j directly', (entrypoint) => {
    expect(pnpmInvocation(['run', 'build'], { npm_execpath: entrypoint })).toEqual({
      command: entrypoint,
      args: ['run', 'build'],
    })
  })

  it.each([undefined, ''])('rejects an unavailable lifecycle entrypoint', (entrypoint) => {
    expect(() => pnpmInvocation([], { npm_execpath: entrypoint }))
      .toThrow('npm_execpath is unavailable; invoke the script through pnpm run')
  })
})

describe('installed pnpm CLI invocation', () => {
  let world: string

  beforeEach(() => { world = mkdtempSync(join(tmpdir(), 'dsh-pnpm-cli-')) })
  afterEach(() => { rmSync(world, { recursive: true, force: true }) })

  function fixture(directory: string, packageName: string, entry: string, declaredBin = entry): string {
    const packageRoot = join(directory, 'node_modules', packageName)
    const entrypoint = join(packageRoot, entry)
    mkdirSync(dirname(entrypoint), { recursive: true })
    writeFileSync(entrypoint, '// test CLI\n')
    const bin = { pnpm: declaredBin }
    writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({
      name: packageName,
      ...packageName === 'corepack' ? { publishConfig: { bin } } : { bin },
    }))
    return entrypoint
  }

  it('passes a declared pnpm JavaScript bin and arguments through Node without shell parsing', () => {
    const entrypoint = fixture(join(world, 'with spaces 工具 $;'), 'pnpm', 'bin/pnpm.cjs')
    expect(pnpmCliInvocation(['run', 'dev:web', 'argument with $; spaces'], { npm_execpath: entrypoint })).toEqual({
      command: process.execPath,
      args: [entrypoint, 'run', 'dev:web', 'argument with $; spaces'],
    })
  })

  it('resolves pnpm beside the PATH shim when npm launched the enclosing gate', () => {
    const npmEntrypoint = fixture(join(world, 'npm'), 'npm', 'bin/npm-cli.js')
    const directory = join(world, 'tooling')
    const pnpmEntrypoint = fixture(directory, 'corepack', 'dist/pnpm.js')
    writeFileSync(join(directory, 'pnpm.cmd'), '@exit /b 99\n')
    expect(pnpmCliInvocation(['--filter', '@deepseek-ai/dsh-web-frontend', 'run', 'watch'], {
      npm_execpath: npmEntrypoint,
      PATH: directory,
    })).toEqual({
      command: process.execPath,
      args: [pnpmEntrypoint, '--filter', '@deepseek-ai/dsh-web-frontend', 'run', 'watch'],
    })
  })

  it('rejects a JavaScript file that is not the owning package declared pnpm bin', () => {
    const wrongEntrypoint = fixture(join(world, 'wrong'), 'corepack', 'dist/pnpm.js', 'dist/yarn.js')
    const directory = join(world, 'valid')
    const pnpmEntrypoint = fixture(directory, 'pnpm', 'bin/pnpm.cjs')
    expect(pnpmCliInvocation(['run', 'dev:web'], { npm_execpath: wrongEntrypoint, Path: directory }).args)
      .toEqual([pnpmEntrypoint, 'run', 'dev:web'])
  })
})
