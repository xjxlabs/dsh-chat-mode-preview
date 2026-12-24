import { readFileSync } from 'node:fs'

const windowsShell = JSON.parse(readFileSync(new URL('./platforms/win32/pwsh.schema.json', import.meta.url), 'utf8')) as { name: string }
const windowsPersistentShell = JSON.parse(readFileSync(new URL('./platforms/win32/persistent-pwsh.schema.json', import.meta.url), 'utf8')) as { name: string }
const windowsPrompt = readFileSync(new URL('./platforms/win32/shell-prompt.txt', import.meta.url), 'utf8').trimEnd()
const posixPrompt = 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.'
const posixPersonaShell = 'Your bash tool runs under a file sandbox — a `[sandbox: file access denied …]` result is policy, not a command bug.'
const windowsPersonaShell = readFileSync(new URL('./platforms/win32/persona-shell.txt', import.meta.url), 'utf8').trimEnd()

/** Compose a platform-specific complete oracle from frozen shared and shell contracts. */
export function platformSchemas(schemas: unknown[], platform: NodeJS.Platform = process.platform, shell: 'standard' | 'persistent' = 'standard'): unknown[] {
  if (platform !== 'win32') return schemas
  const shells = schemas.filter(schema => (schema as { name: string }).name === 'bash')
  if (shells.length === 0) return schemas
  if (shells.length !== 1) throw new Error('expected one POSIX shell schema')
  return [...schemas.filter(schema => (schema as { name: string }).name !== 'bash'), shell === 'persistent' ? windowsPersistentShell : windowsShell]
    .sort((left, right) => (left as { name: string }).name.localeCompare((right as { name: string }).name))
}

/** Replace only the complete owned shell section, leaving every shared prompt byte intact. */
export function platformPrompt(prompt: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return prompt
  return prompt.replace(posixPrompt, windowsPrompt).replace(posixPersonaShell, windowsPersonaShell)
}
