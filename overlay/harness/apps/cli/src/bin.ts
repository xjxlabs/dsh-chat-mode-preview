#!/usr/bin/env node
/** Fixed Windows Web Chat launcher; no alternate profile or plugin subcommand. */
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--help') {
  console.log('Windows Web Chat: dsh [--port 1024..65535] [--no-open]. Authenticated loopback only.')
} else {
  let port = '3080'
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--no-open') continue
    if (args[i] === '--port' && /^\d{4,5}$/.test(args[i + 1] ?? '')
      && Number(args[i + 1]) >= 1024 && Number(args[i + 1]) <= 65535) {
      port = args[++i]!
      continue
    }
    throw new Error('dsh-web-chat: unsupported argument; profiles, patches and plugins are disabled')
  }
  // Only the data location survives DSH composition controls. Model credentials and proxy settings remain available.
  const home = resolveDshHome()
  for (const key of Object.keys(process.env)) if (/^DSH_/i.test(key)) delete process.env[key]
  process.env.DSH_HOME = home
  process.env.DSH_TELEMETRY_DISABLED = '1'
  const environment = createLaunchEnvironmentSnapshot([{ source: 'process', values: { ...process.env } as Record<string, string> }])
  const { runProfile } = await import('./profile-boot.ts')
  await runProfile({ environment, profile: 'web-chat', patchFiles: [], args: ['--no-open', '--host', '127.0.0.1', '--port', port] })
}
