/**
 * One-slot, expiring Host→renderer navigation mailbox.
 *
 * The renderer companion polls through the authenticated DSH web route. A
 * command is delivered at-least-once until the polling client acknowledges
 * both the host epoch and sequence number; later requests supersede older ones. Nothing here
 * changes session data or sends messages.
 */
import { randomBytes } from 'node:crypto'

export class NavigationQueue {
  constructor({ now = () => Date.now(), ttlMs = 10_000, epoch = randomBytes(6).toString('hex') } = {}) {
    this.now = now
    this.ttlMs = ttlMs
    this.epoch = epoch
    this.seq = 0
    this.pending = null
  }

  request(sessionId, action = 'open-session') {
    const cleanAction = typeof action === 'string' && action !== '' ? action : 'open-session'
    if (cleanAction === 'open-session' && (typeof sessionId !== 'string' || sessionId === '')) return 0
    this.seq += 1
    this.pending = {
      seq: this.seq,
      sessionId: typeof sessionId === 'string' ? sessionId : '',
      action: cleanAction,
      expiresAt: this.now() + this.ttlMs,
    }
    return this.seq
  }

  requestSettings() {
    return this.request('', 'open-settings')
  }

  /**
   * @param ackSeq last sequence the renderer has already handled.
   * @param ackEpoch host that issued ackSeq, absent on first contact.
   * @returns reply body. An old renderer cannot clear a fresh command.
   */
  poll(ackSeq, ackEpoch) {
    const ack = Number.isSafeInteger(ackSeq) && ackSeq > 0 ? ackSeq : 0
    const pending = this.pending
    if (pending === null) return { epoch: this.epoch, seq: this.seq, sessionId: null }
    if (this.now() > pending.expiresAt) {
      this.pending = null
      return { epoch: this.epoch, seq: this.seq, sessionId: null }
    }
    if (ackEpoch === this.epoch && ack === pending.seq) {
      this.pending = null
      return { epoch: this.epoch, seq: pending.seq, sessionId: null }
    }
    return {
      epoch: this.epoch,
      seq: pending.seq,
      sessionId: pending.sessionId === '' ? null : pending.sessionId,
      ...(pending.action !== 'open-session' ? { action: pending.action } : {}),
    }
  }

  dispose() {
    this.pending = null
  }
}
