import type { SupabaseClient } from '@supabase/supabase-js'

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
  /**
   * Waiting deliveries more than 15 minutes past their next attempt: the
   * queue is not being drained. Only the SQL summary (0036) computes it.
   */
  stalled?: number
  /** When the oldest delivery still waiting to go was queued. */
  oldestWaitingAt?: string | null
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

type Row = Record<string, string | number | Date | null>
const n = (value: Row[string] | undefined) => Number(value ?? 0)
/** PostgREST sends ISO strings; a direct Postgres driver sends Dates. */
const text = (value: Row[string] | undefined) =>
  value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : String(value)

/**
 * Delivery health counted in Postgres (0036), one entry per organisation that
 * has any deliveries; an organisation with none is absent, which callers read
 * as all zeros. Right past the 1,000-row response cap, unlike tallying rows.
 *
 * Null when the database could not answer: shown as unavailable, never as a
 * healthy queue.
 */
export async function loadDeliveryHealth(
  supabase: SupabaseClient,
  organizationId?: string,
): Promise<Map<string, DeliveryHealth> | null> {
  const { data, error } = await supabase.rpc('delivery_health_summary', {
    p_organization_id: organizationId ?? null,
  })
  if (error || !Array.isArray(data)) return null
  return new Map(
    (data as Row[]).map((row) => [
      String(row.organization_id),
      {
        delivered: n(row.delivered),
        pending: n(row.pending),
        failed: n(row.failed),
        unsendable: n(row.unsendable),
        skipped: n(row.skipped),
        stalled: n(row.stalled),
        lastDeliveredAt: text(row.last_delivered_at),
        oldestWaitingAt: text(row.oldest_waiting_at),
        lastError: text(row.last_error),
        lastUnsendableError: text(row.last_unsendable_error),
      },
    ]),
  )
}

/** The health of an organisation with no deliveries at all. */
export const NO_DELIVERIES: DeliveryHealth = { ...summariseDeliveries([]), stalled: 0, oldestWaitingAt: null }
