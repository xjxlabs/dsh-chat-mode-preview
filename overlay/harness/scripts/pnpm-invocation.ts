/** Resolve shell-free package-manager invocations for build and watcher scripts. */

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'

/**
 * Resolve pnpm's executable and arguments from its lifecycle environment.
 * @param args - Arguments to pass to pnpm.
 * @param environment - Lifecycle environment containing `npm_execpath`.
 * @returns A command and argument array suitable for `spawn` or `spawnSync` without a shell.
 */
export function pnpmInvocation(
  args: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } {
  const entrypoint = environment.npm_execpath
  if (entrypoint === undefined || entrypoint === '') {
    throw new Error('pnpm invocation: npm_execpath is unavailable; invoke the script through pnpm run.')
  }
  if (/\.[cm]?js$/iu.test(entrypoint)) {
    return { command: process.execPath, args: [entrypoint, ...args] }
  }
  return { command: entrypoint, args: [...args] }
}

/**
 * Resolve an installed pnpm JavaScript bin, including when npm launched the caller.
 * @param args - Arguments requiring pnpm rather than the outer package manager.
 * @param environment - Lifecycle and PATH environment used to locate pnpm.
 * @returns Node and the validated pnpm JavaScript entrypoint followed by the arguments.
 */
export function pnpmCliInvocation(
  args: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } {
  const path = Object.entries(environment).find(([name]) => name.toLowerCase() === 'path')?.[1]
  const directories = [...(path?.split(delimiter).filter(Boolean) ?? []), dirname(process.execPath)]
  const candidates = new Set([
    ...environment.npm_execpath ? [environment.npm_execpath] : [],
    ...directories.flatMap(directory => [
      join(directory, 'pnpm'),
      join(directory, 'node_modules/pnpm/bin/pnpm.cjs'),
      join(directory, 'node_modules/pnpm/bin/pnpm.mjs'),
      join(directory, 'node_modules/corepack/dist/pnpm.js'),
    ]),
  ])
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const entrypoint = realpathSync(candidate)
    if (!/\.[cm]?js$/iu.test(entrypoint)) continue
    const packageRoot = dirname(dirname(entrypoint))
    const manifestPath = join(packageRoot, 'package.json')
    if (!existsSync(manifestPath)) continue
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      name?: unknown
      bin?: Record<string, unknown>
      publishConfig?: { bin?: Record<string, unknown> }
    }
    if (manifest.name !== 'pnpm' && manifest.name !== 'corepack') continue
    const declaredBin = manifest.bin?.pnpm ?? manifest.publishConfig?.bin?.pnpm
    if (typeof declaredBin !== 'string') continue
    const declaredPath = resolve(packageRoot, declaredBin)
    if (existsSync(declaredPath) && realpathSync(declaredPath) === entrypoint) {
      return { command: process.execPath, args: [entrypoint, ...args] }
    }
  }
  throw new Error('pnpm invocation: no installed pnpm/corepack JavaScript bin was found in npm_execpath or PATH.')
}
