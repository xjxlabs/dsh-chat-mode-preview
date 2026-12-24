/** Finite preparation write prefixes and retained errors without public event publication. */
import { expect, it } from 'vitest'
import { Session, SessionId, SessionPreparation } from '../src/index.ts'
import type { SessionEvent } from '../src/index.ts'
import type {} from '@deepseek-ai/dsh-session-title'

function append(session: Session, title: string): SessionEvent {
  return session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
}

it('atomically captures the existing prefix and stops accepting on preparation disposal', async () => {
  const session = Session.create(SessionId('capture-prefix'))
  const a = append(session, 'A')
  const preparation = SessionPreparation.create(session)
  const captured: SessionEvent[] = []
  preparation.captureEvents(async (events) => { captured.push(...events) })
  const b = append(session, 'B')
  await preparation.flushEvents()
  expect(captured).toEqual([a, b])
  expect(() => { preparation.captureEvents(async () => {}) }).toThrow(/owned/)
  preparation[Symbol.dispose]()
  append(session, 'C')
  await preparation.flushEvents()
  expect(captured).toEqual([a, b])
  expect(() => { preparation.captureEvents(async () => {}) }).toThrow(/disposed/)
})

it('an earlier flush has a finite prefix while a later accepted write stays pending', async () => {
  const session = Session.create(SessionId('capture-finite'))
  using preparation = SessionPreparation.create(session)
  const first = Promise.withResolvers<undefined>(), later = Promise.withResolvers<undefined>()
  preparation.captureEvents(events => events[0]!.seq === 0 ? first.promise : later.promise)
  append(session, 'A')
  const prefix = preparation.flushEvents()
  append(session, 'B')
  try {
    first.resolve(undefined)
    await prefix
    expect(session.seq).toBe(2)
  } finally { first.resolve(undefined); later.resolve(undefined) }
  await preparation.flushEvents()
})

it.each(['throw', 'reject'] as const)('contains receiver %s while retaining the accepted event and durability failure', async (mode) => {
  const session = Session.create(SessionId(`capture-${mode}`))
  const preparation = SessionPreparation.create(session)
  const fault = new Error('capture writer failed')
  preparation.captureEvents(() => {
    if (mode === 'throw') throw fault
    return Promise.reject(fault)
  })
  const event = append(session, 'accepted')
  expect(session.snapshotEvents()).toEqual([event])
  await expect(preparation.flushEvents()).rejects.toBe(fault)
  preparation[Symbol.dispose]()
  await expect(preparation.flushEvents()).rejects.toBe(fault)
})
