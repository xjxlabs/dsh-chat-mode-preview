import { fileURLToPath } from 'node:url'
import type { WebSnapshotMode } from './scaffold.ts'

/**
 * Select an authored Windows oracle without enabling record or refresh writes.
 * @param scenario - scenario directory under snapshots/web.
 * @param mode - requested replay mode.
 * @param platform - host platform; explicit in selection regression tests.
 * @returns the platform directory and native shell names.
 */
export function platformShellReplay(scenario: string, mode: WebSnapshotMode, platform = process.platform) {
  const windows = platform === 'win32'
  if (windows && mode !== 'replay') throw new Error(`Windows ${scenario} uses an authored oracle; record/refresh is forbidden`)
  return {
    windows,
    shell: windows ? 'pwsh' : 'bash',
    label: windows ? 'Pwsh' : 'Bash',
    newline: windows ? '\r\n' : '\n',
    directory: fileURLToPath(new URL(`../../../snapshots/web/${scenario}${windows ? '-windows' : ''}/`, import.meta.url)),
  }
}
