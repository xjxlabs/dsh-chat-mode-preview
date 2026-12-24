/** Installation-owned Windows Web Chat profile. User composition is never parsed. */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadOverlayPatches, type Profile } from '@deepseek-ai/dsh-app-boot'

/** Resolve the fixed profile without HOME profiles, patches or plugin discovery. */
export function restrictedProfile(): Profile {
  const anchor = fileURLToPath(new URL('../package.json', import.meta.url))
  const require = createRequire(anchor)
  const dir = join(dirname(anchor), 'web-chat')
  const layers = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'].map(packageName => {
    const packageDir = dirname(require.resolve(packageName + '/package.json'))
    const patchPath = join(packageDir, 'cordis.patch.yml')
    return { packageName, packageDir, patchPath, patches: loadOverlayPatches('dsh-web-chat', patchPath) }
  })
  const patchPath = join(dir, 'cordis.patch.yml')
  return { name: 'web-chat', dir, layers, patchPath,
    patches: loadOverlayPatches('dsh-web-chat', patchPath), patchReload: 'startup' }
}
