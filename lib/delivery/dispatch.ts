import type { SupabaseClient } from '@supabase/supabase-js'
import { buildPayload, sanitiseAttribution, type DeliveryPayload } from '@/lib/delivery/payload'
import { eventPolicy } from '@/lib/delivery/event-policy'
import {
  buildMetaBody,
  metaAcceptedEvents,
  metaEndpoint,
  metaError,
} from '@/lib/delivery/meta'
import { decryptSecret } from '@/lib/crypto'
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

const REQUEST_TIMEOUT_MS = 10_000

/** Meta accepts an event_time no older than this, and never a future one. */
const SEVEN_DAYS_MS = 7 * 86400_000

/**
 * How long one run keeps claiming and sending. The route's maxDuration is 60s
 * and one send may take REQUEST_TIMEOUT_MS, so no new send starts after this.
 * Anything claimed but not sent is released when its 2-minute claim lapses
 * (claim_event_deliveries) and goes in the next run: delayed, never lost, and
 * its attempt count is untouched.
 */
const RUN_BUDGET_MS = 40_000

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
  budgetMs = RUN_BUDGET_MS,
): Promise<DispatchResult> {
  const admin = client ?? createSupabaseAdminClient()
  const deadline = Date.now() + budgetMs
  const total: DispatchResult = { considered: 0, delivered: 0, failed: 0, skipped: 0 }

  // claim_event_deliveries hands out at most 5 at a time (0016). Claiming once
  // meant a run asked for 200 sent 5 - the daily Vercel cron drained 5 a day -
  // so keep claiming until the batch is used, the queue is empty, or time is up.
  while (total.considered < batchSize && Date.now() < deadline) {
    const due = await claimDeliveries(admin, batchSize - total.considered)
    if (due.length === 0) break
    const result = await deliverClaimed(admin, due, deadline)
    total.considered += result.considered
    total.delivered += result.delivered
    total.failed += result.failed
    total.skipped += result.skipped
  }
  return total
}

/** Deliver one newly-created event without draining another client's queue. */
export async function dispatchTrackingEvent(
  trackingEventId: string,
  client?: SupabaseClient,
): Promise<DispatchResult> {
  const admin = client ?? createSupabaseAdminClient()
  const due = await claimDeliveries(admin, 1, trackingEventId)
  return deliverClaimed(admin, due)
}

async function claimDeliveries(
  admin: SupabaseClient,
  batchSize: number,
  trackingEventId: string | null = null,
): Promise<DueDelivery[]> {
  const { data, error } = await admin.rpc('claim_event_deliveries', {
    batch_size: Math.min(Math.max(Math.trunc(batchSize), 1), 200),
    only_tracking_event_id: trackingEventId,
  })
  if (error) throw new Error(`could not claim the delivery queue: ${error.message}`)

  return (data ?? []).map((row: Record<string, unknown>) => ({
    id: String(row.delivery_id),
    organization_id: String(row.organization_id),
    tracking_event_id: String(row.tracking_event_id),
    attempts: Number(row.attempts),
  }))
}

async function deliverClaimed(
  admin: SupabaseClient,
  due: DueDelivery[],
  deadline = Number.POSITIVE_INFINITY,
): Promise<DispatchResult> {
  const result: DispatchResult = {
    considered: due.length,
    delivered: 0,
    failed: 0,
    skipped: 0,
  }

  for (const delivery of due) {
    // Out of time: leave the rest claimed; the claim lapses and they go next run.
    if (Date.now() >= deadline) {
      result.considered -= 1
      continue
    }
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
      .select(
        'id, provider, endpoint_url, secret_encrypted, enabled, test_mode, meta_pixel_id, meta_capi_token_encrypted, meta_test_event_code, approved_events',
      )
      .eq('organization_id', delivery.organization_id)
      .maybeSingle(),
    admin
      .from('tracking_events')
      .select('event_name, event_id, occurred_at, value_minor, currency, lead_id, commerce_order_id, source_id')
      .eq('id', delivery.tracking_event_id)
      .eq('organization_id', delivery.organization_id)
      .maybeSingle(),
  ])

  // Permanent: no retry brings a missing row back. Marked failed without the
  // flag, the claim's 2-minute lease made it come round again for ever.
  if (!event) {
    await failure(admin, delivery.id, delivery.attempts + 1, 'event missing', true)
    return 'failed'
  }

  // The integration may have been added or disabled since the row was queued.
  if (!integration?.enabled) {
    await mark(admin, delivery.id, { status: 'skipped_no_integration' })
    return 'skipped'
  }

  // The client decides what may leave the platform. An event that is not on the
  // list stays in the CRM and in tracking_events; it is just not sent. Not replayed
  // when approved later (see META_EVENT_ALLOWLIST.md): the requeue trigger only
  // wakes skipped_no_integration, on purpose.
  if (!eventPolicy(integration.approved_events, event.event_name).send) {
    await mark(admin, delivery.id, { status: 'skipped_event_not_approved', last_error: null })
    return 'skipped'
  }

  let payload: DeliveryPayload
  if (event.commerce_order_id) {
    const [{ data: order }, { data: organization }, { data: voids }] = await Promise.all([
      admin.from('commerce_orders').select('*').eq('id', event.commerce_order_id).eq('organization_id', delivery.organization_id).maybeSingle(),
      admin.from('organizations').select('slug, status').eq('id', delivery.organization_id).maybeSingle(),
      admin.from('commerce_order_voids').select('id').eq('order_id', event.commerce_order_id).eq('organization_id', delivery.organization_id),
    ])
    const { data: connection } = order ? await admin.from('commerce_connections').select('integration_id, enabled, consent_notice_verified')
      .eq('id', order.connection_id).eq('organization_id', delivery.organization_id).maybeSingle() : { data: null }
    if (!order || !organization || !connection || !voids || connection.integration_id !== integration.id || integration.provider !== 'meta_capi') {
      await failure(admin, delivery.id, delivery.attempts + 1, 'commerce source or destination unavailable', false)
      return 'failed'
    }
    if (!connection.enabled || organization.status !== 'active') {
      await mark(admin, delivery.id, { status: 'skipped_no_integration' }); return 'skipped'
    }
    if (!order.consent_marketing || !connection.consent_notice_verified) {
      await mark(admin, delivery.id, { status: 'skipped_no_consent' }); return 'skipped'
    }
    const age = Date.now() - new Date(order.occurred_at).getTime()
    if (voids.length || order.quarantine_reason || age < 0 || age >= SEVEN_DAYS_MS || (!order.livemode && !integration.test_mode)) {
      await failure(admin, delivery.id, delivery.attempts + 1,
        voids.length ? 'order voided; cannot replay' : !order.livemode && !integration.test_mode ? 'Stripe test payment requires Meta test mode' : 'event outside accepted time window', true)
      return 'failed'
    }
    payload = {
      client: organization.slug, event_name: 'sale', event_id: event.event_id,
      event_time: Math.floor(new Date(order.occurred_at).getTime() / 1000), event_time_iso: order.occurred_at,
      action_source: 'website', test_mode: integration.test_mode === true,
      value: Number(order.amount_minor) / 10 ** order.currency_exponent, currency: order.currency,
      user_data: order.match_data, attribution: { landing_page: order.source_url },
      lead_reference: '', order_id: order.provider_order_id,
    }
  } else {
  const [{ data: lead }, { data: organization }] = await Promise.all([
    admin
      .from('leads')
      .select('*')
      .eq('id', event.lead_id)
      .eq('organization_id', delivery.organization_id)
      .maybeSingle(),
    admin
      .from('organizations')
      .select('slug')
      .eq('id', delivery.organization_id)
      .maybeSingle(),
  ])

  if (!lead || !organization) {
    await failure(admin, delivery.id, delivery.attempts + 1, 'lead missing', true)
    return 'failed'
  }

  // Consent is re-checked at send time, not just when the row was queued. A
  // withdrawal between the two must stop the send.
  if (!lead.consent_marketing) {
    await mark(admin, delivery.id, { status: 'skipped_no_consent' })
    return 'skipped'
  }

  // A sale voided as a correction before its Purchase went out must not go out
  // now. Permanent: the corrected amount is a new sale with its own event.
  if (event.event_name === 'sale' && event.source_id) {
    const { data: sale } = await admin
      .from('sales')
      .select('voided_at')
      .eq('id', event.source_id)
      .eq('organization_id', delivery.organization_id)
      .maybeSingle()
    if (sale?.voided_at) {
      await failure(
        admin,
        delivery.id,
        delivery.attempts + 1,
        'The sale was voided as a correction, so its Purchase is not sent.',
        true,
      )
      return 'failed'
    }
  }

  // Meta refuses an event_time in the future, or older than the seven days it
  // accepts, and answers with an opaque code 100. The commerce path has guarded
  // this since it was written; the lead path never did, which is how a sale
  // mistyped with next week's date reached Meta, failed, and parked itself in
  // Tracking health behind an error naming no field.
  //
  // Caught here it says what to do instead, and it is permanent because no
  // number of retries makes a wrong date right.
  const age = Date.now() - new Date(event.occurred_at).getTime()
  if (age < 0) {
    await failure(
      admin,
      delivery.id,
      delivery.attempts + 1,
      'The recorded date is in the future. Void the sale and record it again with the right date, or correct the appointment, then retry.',
      true,
    )
    return 'failed'
  }
  if (age >= SEVEN_DAYS_MS) {
    await failure(
      admin,
      delivery.id,
      delivery.attempts + 1,
      'Older than the seven days Meta accepts, so it can no longer be reported.',
      true,
    )
    return 'failed'
  }

  payload = buildPayload({
    event,
    lead,
    organizationSlug: organization.slug,
    testMode: integration.test_mode === true,
  })
  }

  const attempts = delivery.attempts + 1

  try {
    const outcome =
      integration.provider === 'meta_capi'
        ? await sendToMeta(integration, payload)
        : await sendToContainer(integration, payload)

    if (outcome.ok) {
      await mark(admin, delivery.id, {
        status: 'delivered',
        attempts,
        delivered_at: new Date().toISOString(),
        last_error: null,
      })
      return 'delivered'
    }

    await failure(admin, delivery.id, attempts, outcome.error, outcome.permanent ?? false)
    return 'failed'
  } catch (err) {
    await failure(admin, delivery.id, attempts, 'Delivery request failed; retry scheduled.')
    return 'failed'
  }
}

type SendResult = { ok: true } | { ok: false; error: string; permanent?: boolean }

/** Belt and braces: nothing token-shaped is ever written to last_error. */
function scrub(message: string): string {
  return message.replace(/access_token=[^&\s]+/gi, 'access_token=[redacted]')
}

/** The client's own tagging container, which fans out to Meta, Google and GA4. */
async function sendToContainer(
  integration: { endpoint_url: string | null; secret_encrypted: string | null },
  payload: DeliveryPayload,
): Promise<SendResult> {
  if (!integration.endpoint_url) return { ok: false, error: 'no endpoint configured' }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (integration.secret_encrypted) {
    headers.Authorization = `Bearer ${decryptSecret(integration.secret_encrypted)}`
  }

  const response = await fetch(integration.endpoint_url, {
    method: 'POST',
    headers,
    // A container fans out to Meta, so it gets the same reduced URL.
    body: JSON.stringify({ ...payload, attribution: sanitiseAttribution(payload.attribution) }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })

  if (response.ok) return { ok: true }
  return { ok: false, error: `container responded ${response.status}` }
}

/**
 * Meta's Conversions API directly, for a client who has a pixel but no
 * container yet. Same event stream, one destination instead of a fan-out.
 */
async function sendToMeta(
  integration: {
    meta_pixel_id: string | null
    meta_capi_token_encrypted: string | null
    meta_test_event_code: string | null
    test_mode: boolean | null
  },
  payload: DeliveryPayload,
): Promise<SendResult> {
  if (!integration.meta_pixel_id || !integration.meta_capi_token_encrypted) {
    return { ok: false, error: 'no Meta credentials configured' }
  }

  const body = buildMetaBody(payload, {
    accessToken: decryptSecret(integration.meta_capi_token_encrypted),
    // Test Events only matches while the destination is in test mode; sending a
    // code otherwise would keep real conversions out of the live pixel.
    testEventCode: integration.test_mode ? integration.meta_test_event_code : null,
  })

  const response = await fetch(metaEndpoint(integration.meta_pixel_id), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })

  const responseBody = await response.text()
  if (response.ok) {
    if (metaAcceptedEvents(responseBody) !== null) return { ok: true }
    return { ok: false, error: 'Meta returned no accepted-event receipt' }
  }
  let transient = response.status === 429 || response.status >= 500
  let code: number | undefined
  try { const detail = JSON.parse(responseBody)?.error; transient ||= detail?.is_transient === true; code = detail?.code } catch { /* status is sufficient */ }
  // Logged, not stored. Meta's own text names the field it rejected, which is
  // the difference between "check your payload" and "event_source_url is a
  // domain Meta has blocked" -- a question that otherwise costs an hour in
  // Events Manager. It stays out of last_error because that is readable by
  // anyone who can see the client's workspace and the message can echo customer
  // fields; the server log is access-controlled and short-lived. Scrubbed and
  // bounded for the same reason.
  console.error('[dispatch] Meta rejected event', {
    pixel: integration.meta_pixel_id,
    status: response.status,
    detail: scrub(metaError(response.status, responseBody)).slice(0, 300),
  })
  // Provider messages can echo customer fields or credentials. Store a safe code.
  return { ok: false, error: `Meta rejected event (HTTP ${response.status}${typeof code === 'number' ? `, code ${code}` : ''}). Check destination credentials and payload in Test Events.`, permanent: !transient }
}

async function failure(
  admin: SupabaseClient,
  id: string,
  attempts: number,
  reason: string,
  permanent = false,
): Promise<void> {
  await mark(admin, id, {
    status: 'failed',
    permanent_failure: permanent,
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
  const { error } = await admin
    .from('event_deliveries')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
  if (error) throw new Error(`could not update delivery ${id}: ${error.message}`)
}
