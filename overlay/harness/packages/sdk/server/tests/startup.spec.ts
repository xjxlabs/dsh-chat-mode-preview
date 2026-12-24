import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { describe, expect, it, vi } from 'vitest'
import type { JsonRpcTransportPeer } from '@deepseek-ai/dsh-sdk-protocol'
import { HarnessSdkJsonRpcServer } from '../src/server.ts'

const params = { cwd: '.', provider: 'deepseek-official', model: 'startup-test' }
const transport: JsonRpcTransportPeer = {
  request: () => Promise.reject(new Error('no outbound requests')),
  notify: () => {},
}

describe('one SDK startup generation', () => {
  it('keeps completed startup readiness independent of later live-update failures', async () => {
    const ctx = new Context()
    await ctx.plugin(Loader)
    const loader = ctx.loader
    try {
      const readiness = loader.ready()
      await readiness
      loader.builtins['live-failure'] = () => { throw new Error('live update failed') }
      await expect(loader.create({ name: 'cordis:live-failure' })).rejects.toThrow('live update failed')
      expect(loader.ready()).toBe(readiness)
      await expect(readiness).resolves.toBeUndefined()
      expect(loader.getTasks()).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('does not commit initialize after disposal during model resolution', async () => {
    const ctx = new Context()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const resolveCallConfig = vi.fn(async () => { entered.resolve(); await release.promise })
    ctx.reflect.provide('llm', { listProviders: () => [{ id: 'deepseek-official', name: 'test' }], resolveCallConfig })
    const server = new HarnessSdkJsonRpcServer(ctx, transport)
    const task = server.initialize(params)
    const observed = task.catch((error: unknown) => error)
    try {
      await entered.promise
      expect(server.initialize(params)).toBe(task)
      await server.shutdown()
      await ctx.fiber.dispose()
      release.resolve()
      await expect(observed).resolves.toMatchObject({ message: 'SDK startup instance was disposed; create a new runtime to retry' })
      expect(resolveCallConfig).toHaveBeenCalledTimes(1)
      expect(server.initialize(params)).toBe(task)
    } finally {
      release.resolve()
      await observed
      await ctx.fiber.dispose()
    }
  })

  it('keeps the first settled failure rather than config order or a later error', async () => {
    const ctx = new Context()
    await ctx.plugin(Loader)
    const loader = ctx.loader
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const first = new Error('first by settlement')
    loader.builtins['later'] = async () => { entered.resolve(); await release.promise; throw new Error('secondary failure') }
    loader.builtins['first'] = () => { throw first }
    const update = loader.root.update([
      { id: 'later', name: 'cordis:later' },
      { id: 'first', name: 'cordis:first' },
    ]).catch((error: unknown) => error)
    try {
      await entered.promise
      const readiness = loader.ready()
      const outcome = readiness.catch((error: unknown) => error)
      release.resolve()
      await update
      expect(await outcome).toMatchObject({ cause: first })
      expect(loader.ready()).toBe(readiness)
      expect(loader.getTasks()).toEqual([])
    } finally {
      release.resolve()
      await update
      await ctx.fiber.dispose()
    }
  })

  it('retains a real Loader failure after rollback, without a late fallback registration', async () => {
    const ctx = new Context()
    await ctx.plugin(Loader)
    const loader = ctx.loader
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const original = new Error('authoritative startup failure')
    let liveEffects = 0
    let server: HarnessSdkJsonRpcServer | undefined
    loader.builtins['startup-owner'] = (owner: Context) => {
      server = new HarnessSdkJsonRpcServer(owner, transport)
      owner.effect(() => {
        liveEffects++
        return async () => { liveEffects--; await server?.shutdown() }
      })
    }
    loader.builtins['startup-failure'] = async () => {
      entered.resolve()
      await release.promise
      throw original
    }
    const update = loader.root.update([
      { id: 'owner', name: 'cordis:startup-owner' },
      { id: 'failure', name: 'cordis:startup-failure' },
    ]).catch((error: unknown) => error)
    try {
      await entered.promise
      expect(server).toBeDefined()
      const register = vi.spyOn(ctx.registry, 'plugin')
      const first = server!.initialize(params)
      expect(server!.initialize(params)).toBe(first)
      const observed = first.catch((error: unknown) => error)
      release.resolve()
      await update
      const failure = await observed as Error
      expect(failure.message).toContain(original.message)
      expect(failure.message).not.toContain('inactive context')
      expect(failure.cause).toBe(original)
      expect(register).not.toHaveBeenCalled()
      expect(liveEffects).toBe(0)
      expect([...loader.entries()]).toEqual([])
      expect(loader.getTasks()).toEqual([])
      expect(server!.initialize(params)).toBe(first)
      await expect(loader.ready()).rejects.toBe(failure)
      await server!.shutdown()
    } finally {
      release.resolve()
      await update
      await ctx.fiber.dispose()
    }
  })

  it('does not reuse an old continuation after disposal; a new instance starts independently', async () => {
    const old = new Context()
    await old.plugin(Loader)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    old.loader.builtins['pending'] = async () => { entered.resolve(); await release.promise }
    const pending = old.loader.create({ name: 'cordis:pending' }).catch((error: unknown) => error)
    await entered.promise
    const server = new HarnessSdkJsonRpcServer(old, transport)
    const register = vi.spyOn(old.registry, 'plugin')
    const first = server.initialize(params)
    const observed = first.catch((error: unknown) => error)
    await server.shutdown()
    release.resolve()
    await pending
    await expect(observed).resolves.toMatchObject({ message: 'SDK startup instance was disposed; create a new runtime to retry' })
    expect(register).not.toHaveBeenCalled()
    expect(server.initialize(params)).toBe(first)
    await old.fiber.dispose()

    const fresh = new Context()
    const resolveCallConfig = vi.fn(async () => ({}))
    fresh.reflect.provide('llm', { listProviders: () => [{ id: 'deepseek-official', name: 'test' }], resolveCallConfig })
    const replacement = new HarnessSdkJsonRpcServer(fresh, transport)
    try {
      const next = replacement.initialize(params)
      expect(replacement.initialize(params)).toBe(next)
      await expect(next).resolves.toHaveProperty('serverInfo')
      expect(resolveCallConfig).toHaveBeenCalledTimes(1)
      expect(replacement.initialize(params)).toBe(next)
      await replacement.shutdown()
    } finally {
      await fresh.fiber.dispose()
    }
  })
})
