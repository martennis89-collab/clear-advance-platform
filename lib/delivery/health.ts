/**
 * What the delivery queue says about one client, read from our own record
 * rather than a vendor's status page.
 *
 * The distinction this module exists for: a failure that can still be retried
 * and one that never can are different facts, and counting them together told
 * the operator the wrong thing twice over. Meta refuses an event older than
 * seven days, so a sale reported late fails permanently - and the client page
 * then read "Failing" for ever, under an error advising a credentials check
 * that would find nothing wrong, while everything since was delivering
 * perfectly.
 */

export interface DeliveryRow {
  status: string
  delivered_at?: string | null
  last_error?: string | null
  permanent_failure?: boolean | null
}

export interface DeliveryHealth {
  delivered: number
  pending: number
  /** Failed, and the queue will try again. This is what "Failing" means. */
  failed: number
  /** Failed for good: no retry will ever change the outcome. */
  unsendable: number
  skipped: number
  lastDeliveredAt: string | null
  /** The most recent retryable error, which an operator can still act on. */
  lastError: string | null
  /** The most recent permanent one, which they can only be told about. */
  lastUnsendableError: string | null
}

export function summariseDeliveries(rows: readonly DeliveryRow[]): DeliveryHealth {
  const health: DeliveryHealth = {
    delivered: 0,
    pending: 0,
    failed: 0,
    unsendable: 0,
    skipped: 0,
    lastDeliveredAt: null,
    lastError: null,
    lastUnsendableError: null,
  }

  for (const row of rows) {
    if (row.status === 'delivered') {
      health.delivered += 1
      // ISO-8601 in UTC sorts lexically, so this needs no date parsing.
      if (!health.lastDeliveredAt || (row.delivered_at ?? '') > health.lastDeliveredAt) {
        health.lastDeliveredAt = row.delivered_at ?? null
      }
    } else if (row.status === 'pending') {
      health.pending += 1
    } else if (row.status === 'failed') {
      if (row.permanent_failure) {
        health.unsendable += 1
        health.lastUnsendableError = row.last_error ?? health.lastUnsendableError
      } else {
        health.failed += 1
        health.lastError = row.last_error ?? health.lastError
      }
    } else {
      health.skipped += 1
    }
  }

  return health
}
