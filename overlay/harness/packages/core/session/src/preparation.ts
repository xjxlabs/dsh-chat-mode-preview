/**
 * Ownership of one unpublished Session before registry publication.
 * @module @deepseek-ai/dsh-session/preparation
 */

import type { Session } from './index.ts'
import type { SessionEvent } from './types.ts'

const receivers = new WeakMap<Session, (events: readonly SessionEvent[]) => void>()

/**
 * Deliver an accepted detached event without making it publicly observable.
 * @param session - exact unpublished Session with an optional capture owner.
 * @param event - immutable event already accepted into its log.
 */
export function receivePreparedEvent(session: Session, event: SessionEvent): void {
  receivers.get(session)?.([event])
}

/**
 * Transfer event ownership to the store's synchronous publication hooks.
 * @param session - exact Session whose store attachment is already installed.
 */
export function releasePreparedEvents(session: Session): void {
  receivers.delete(session)
}

/** Options for a preparation whose provider retains unpublished state. */
export interface SessionPreparationOptions {
  /** Release provider-owned state when the Session was not published. */
  readonly release?: () => void
}

/**
 * One exact unpublished Session and the provider state that keeps it usable.
 * Disposal is synchronous and idempotent. Providers decide whether release
 * returns the Session to a cache or discards it; publication may consume that
 * state before disposal, making the callback a no-op.
 */
export class SessionPreparation implements Disposable {
  private released = false
  private receive: ((events: readonly SessionEvent[]) => void) | undefined
  private pending: Promise<void> = Promise.resolve()
  private failure: { error: unknown } | undefined

  /** The exact Session to use for setup and publication. */
  readonly session: Session

  private constructor(
    session: Session,
    private readonly options: SessionPreparationOptions,
  ) {
    this.session = session
  }

  /**
   * Wrap an unpublished Session in one preparation lifetime.
   * @param session - exact unpublished Session.
   * @param options - optional provider release behavior.
   * @returns a preparation disposed after publication or rollback.
   */
  static create(session: Session, options?: SessionPreparationOptions): SessionPreparation {
    return new SessionPreparation(session, options ?? {})
  }

  /**
   * Own the detached log prefix and subsequent accepted events until store entry.
   * The receiver admits each batch synchronously; its asynchronous errors remain
   * observable through {@link flushEvents}, including after handoff or disposal.
   * @param append - the owning writer's ordered append operation.
   */
  captureEvents(append: (events: readonly SessionEvent[]) => Promise<void>): void {
    if (this.released || this.receive !== undefined || receivers.has(this.session)) {
      throw new Error('Session preparation event capture is already owned or disposed')
    }
    this.receive = (events) => {
      let writing: Promise<void>
      try { writing = append(events) }
      catch (error: unknown) { this.failure ??= { error }; return }
      const observed = writing.catch((error: unknown) => { this.failure ??= { error } })
      this.pending = Promise.all([this.pending, observed]).then(() => {})
    }
    receivers.set(this.session, this.receive)
    const prefix = this.session.snapshotEvents()
    if (prefix.length > 0) this.receive(prefix)
  }

  /**
   * Wait for the finite accepted prefix captured at this call, retaining failures.
   * Later events remain owned but cannot prolong this barrier indefinitely.
   * @returns settlement of the captured writes; rejects on any observed capture failure.
   */
  flushEvents(): Promise<void> {
    return this.pending.then(() => {
      if (this.failure !== undefined) throw this.failure.error
    })
  }

  /** Release provider state once when this preparation leaves its caller. */
  [Symbol.dispose](): void {
    if (this.released) return
    this.released = true
    if (receivers.get(this.session) === this.receive) receivers.delete(this.session)
    this.options.release?.()
  }
}
