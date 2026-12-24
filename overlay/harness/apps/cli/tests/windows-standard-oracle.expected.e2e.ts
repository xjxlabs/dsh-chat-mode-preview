import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DeepSeekHarness, type HarnessNotification } from '@deepseek-ai/dsh-sdk-client'
import { startMockLlmServer } from '@deepseek-ai/dsh-llm-mock-server'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const shellSchema: unknown = JSON.parse(await readFile(join(root, 'snapshots/sdk/platforms/win32/pwsh.schema.json'), 'utf8'))

// Only this OS-behavior owner is platform-specific; the full SDK replay is not skipped.
describe.skipIf(process.platform !== 'win32')('Windows built SDK default-composition shell oracle', () => {
  for (const scenario of [
    { name: 'writes and reads a real file', tool: 'pwsh', command: "Set-Content -LiteralPath proof.txt -Value 'windows-oracle' -NoNewline; Write-Output (Get-Content -LiteralPath proof.txt -Raw)", outcome: 'success' },
    { name: 'rejects Bash-only syntax without creating its file', tool: 'pwsh', command: 'if [[ 1 == 1 ]]; then echo wrong > forbidden.txt; fi', outcome: 'syntax' },
    { name: 'does not register the Bash tool', tool: 'bash', command: 'echo wrong > forbidden.txt', outcome: 'missing' },
  ]) {
    it(scenario.name, { retry: 0 }, async () => {
      expect(process.platform, 'this owner executes the Windows behavior gate').toBe('win32')
      const bin = join(root, 'apps/cli/lib/bin.js')
      expect(existsSync(bin), 'built CLI is a prerequisite, never source fallback').toBe(true)
      const cwd = await mkdtemp(join(tmpdir(), 'standard-win-oracle-'))
      const mock = await startMockLlmServer({
        sequence: ['tool_call_success', 'success'],
        toolName: scenario.tool,
        toolArguments: JSON.stringify({ command: scenario.command, description: 'Verify platform shell behavior independently' }),
        successText: 'done',
        chunkDelayMs: 0,
      })
      const patch = join(cwd, 'model.patch.yml')
      await writeFile(patch, JSON.stringify([
        { id: 'llm-deepseek', config: { baseURL: mock.baseURL, models: [{ id: 'deepseek-v4-flash' }] } },
        { id: 'session-title-llm', disabled: true },
        { id: 'plugin-package-inventory-deepseek', disabled: true },
        { id: 'skill-filesystem', config: { includeDefaultRoots: false } },
        { id: 'permission', disabled: true },
        { id: 'sandbox-policy', config: { mode: 'danger-full-access', workspaceRoot: cwd } },
        { id: 'approval', config: { policy: 'never' } },
      ]))
      const harness = new DeepSeekHarness({ dshBin: bin, profile: 'sdk', patches: [patch], dshHome: join(cwd, '.dsh'), cwd, processCwd: cwd, env: { ...process.env, DEEPSEEK_API_KEY: 'test-only', DSH_TELEMETRY_DISABLED: '1', DSH_AGENTS_HOME: join(cwd, '.agents') } })
      const notifications: HarnessNotification[] = []
      try {
        await harness.start()
        await harness.run('Perform the supplied platform contract probe.', { onNotification: (n) => { notifications.push(n) } })
        const events = notifications.filter(n => n.method === 'session.event').map(n => n.params.event as { type: string; data: Record<string, unknown> })
        const header = events.find(e => e.type === 'request/header')?.data.header as { tools: { name: string }[] }
        expect(header.tools.find(t => t.name === 'pwsh')).toEqual(shellSchema)
        expect(header.tools.some(t => t.name === 'bash')).toBe(false)
        const result = events.find(e => e.type === 'tool/result')?.data
        expect(result, JSON.stringify(events.filter(e => e.type === 'turn/end'))).toBeDefined()
        const block = (result?.message as { content: { content: { type: string; text?: string }[]; isError: boolean }[] }).content[0]!
        const output = block.content.map(item => item.text ?? '').join('')
        if (scenario.outcome === 'success') {
          expect(await readFile(join(cwd, 'proof.txt'), 'utf8')).toBe('windows-oracle')
          expect(block.isError).toBe(false)
          expect(output).toBe('windows-oracle\r\n')
        } else {
          expect(existsSync(join(cwd, 'forbidden.txt'))).toBe(false)
          if (scenario.outcome === 'missing') {
            expect(block.isError).toBe(true)
            expect(output).toBe('Error: unknown tool "bash"')
          } else {
            expect(output.endsWith('[exit code: 1]')).toBe(true)
          }
        }
      } finally {
        await harness.close()
        await mock.close()
        await rm(cwd, { recursive: true, force: true })
      }
    })
  }
})
