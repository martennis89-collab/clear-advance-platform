import type { SupabaseClient } from '@supabase/supabase-js'
import { buildPayload, type DeliveryPayload } from '@/lib/delivery/payload'
import { buildMetaBody, metaEndpoint, metaError } from '@/lib/delivery/meta'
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
      .select(
        'provider, endpoint_url, secret, enabled, test_mode, meta_pixel_id, meta_capi_token_encrypted, meta_test_event_code',
      )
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

    await failure(admin, delivery.id, attempts, outcome.error)
    return 'failed'
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'request failed'
    await failure(admin, delivery.id, attempts, scrub(reason))
    return 'failed'
  }
}

type SendResult = { ok: true } | { ok: false; error: string }

/** Belt and braces: nothing token-shaped is ever written to last_error. */
function scrub(message: string): string {
  return message.replace(/access_token=[^&\s]+/gi, 'access_token=[redacted]')
}

/** The client's own tagging container, which fans out to Meta, Google and GA4. */
async function sendToContainer(
  integration: { endpoint_url: string | null; secret: string | null },
  payload: DeliveryPayload,
): Promise<SendResult> {
  if (!integration.endpoint_url) return { ok: false, error: 'no endpoint configured' }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (integration.secret) headers.Authorization = `Bearer ${integration.secret}`

  const response = await fetch(integration.endpoint_url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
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

  if (response.ok) return { ok: true }
  return { ok: false, error: metaError(response.status, await response.text()) }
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
