import type { SupabaseClient } from '@supabase/supabase-js'
import { buildPayload } from '@/lib/delivery/payload'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * The dispatcher.
 *
 * Reads due deliveries, posts each event to its client's container, records
 * what happened. Runs on a schedule rather than inline with the pipeline: a
 * receptionist marking an appointment attended must not wait on an HTTP call to
 * Stape, and must not see an error if Stape is having a bad afternoon.
 *
 * Every failure is retried with backoff and every attempt is recorded, because
 * a conversion that silently failed to send is worse than one that never
 * existed - it makes the ad platform's model confidently wrong.
 */

const MAX_ATTEMPTS = 8
const REQUEST_TIMEOUT_MS = 10_000

/** 1m, 2m, 4m ... capped at 6h. Long enough to ride out an outage. */
function backoffMs(attempts: number): number {
  return Math.min(2 ** attempts * 60_000, 6 * 60 * 60 * 1000)
}

export interface DispatchResult {
  considered: number
  delivered: number
  failed: number
  skipped: number
}

interface DueDelivery {
  id: string
  organization_id: string
  tracking_event_id: string
  attempts: number
}

export async function dispatchDueEvents(
  batchSize = 50,
  client?: SupabaseClient,
): Promise<DispatchResult> {
  const admin = client ?? createSupabaseAdminClient()
  const result: DispatchResult = { considered: 0, delivered: 0, failed: 0, skipped: 0 }

  const { data: due, error } = await admin
    .from('event_deliveries')
    .select('id, organization_id, tracking_event_id, attempts')
    .in('status', ['pending', 'failed'])
    .lt('attempts', MAX_ATTEMPTS)
    .lte('next_attempt_at', new Date().toISOString())
    .order('next_attempt_at')
    .limit(batchSize)

  if (error) throw new Error(`could not read the delivery queue: ${error.message}`)

  result.considered = due?.length ?? 0

  for (const delivery of (due ?? []) as DueDelivery[]) {
    const outcome = await deliverOne(admin, delivery)
    result[outcome] += 1
  }

  return result
}

async function deliverOne(
  admin: SupabaseClient,
  delivery: DueDelivery,
): Promise<'delivered' | 'failed' | 'skipped'> {
  const [{ data: integration }, { data: event }] = await Promise.all([
    admin
      .from('integrations')
      .select('endpoint_url, secret, enabled, test_mode')
      .eq('organization_id', delivery.organization_id)
      .maybeSingle(),
    admin
      .from('tracking_events')
      .select('event_name, event_id, occurred_at, value_minor, currency, lead_id')
      .eq('id', delivery.tracking_event_id)
      .maybeSingle(),
  ])

  if (!event) {
    await mark(admin, delivery.id, { status: 'failed', last_error: 'event missing' })
    return 'failed'
  }

  // The integration may have been added or disabled since the row was queued.
  if (!integration?.enabled) {
    await mark(admin, delivery.id, { status: 'skipped_no_integration' })
    return 'skipped'
  }

  const [{ data: lead }, { data: organization }] = await Promise.all([
    admin.from('leads').select('*').eq('id', event.lead_id).maybeSingle(),
    admin
      .from('organizations')
      .select('slug')
      .eq('id', delivery.organization_id)
      .maybeSingle(),
  ])

  if (!lead || !organization) {
    await mark(admin, delivery.id, { status: 'failed', last_error: 'lead missing' })
    return 'failed'
  }

  // Consent is re-checked at send time, not just when the row was queued. A
  // withdrawal between the two must stop the send.
  if (!lead.consent_marketing) {
    await mark(admin, delivery.id, { status: 'skipped_no_consent' })
    return 'skipped'
  }

  const payload = buildPayload({
    event,
    lead,
    organizationSlug: organization.slug,
    testMode: integration.test_mode === true,
  })

  const attempts = delivery.attempts + 1

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (integration.secret) headers.Authorization = `Bearer ${integration.secret}`

    const response = await fetch(integration.endpoint_url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (response.ok) {
      await mark(admin, delivery.id, {
        status: 'delivered',
        attempts,
        delivered_at: new Date().toISOString(),
        last_error: null,
      })
      return 'delivered'
    }

    await failure(admin, delivery.id, attempts, `container responded ${response.status}`)
    return 'failed'
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'request failed'
    await failure(admin, delivery.id, attempts, reason)
    return 'failed'
  }
}

async function failure(
  admin: SupabaseClient,
  id: string,
  attempts: number,
  reason: string,
): Promise<void> {
  await mark(admin, id, {
    status: 'failed',
    attempts,
    last_error: reason.slice(0, 500),
    next_attempt_at: new Date(Date.now() + backoffMs(attempts)).toISOString(),
  })
}

async function mark(
  admin: SupabaseClient,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await admin
    .from('event_deliveries')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
}
