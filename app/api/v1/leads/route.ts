import { after, NextResponse, type NextRequest } from 'next/server'
import { dispatchTrackingEvent } from '@/lib/delivery/dispatch'
import { bearerToken, resolveApiKey, touchApiKey } from '@/lib/ingest/apiKeys'
import {
  decodeLeadFeedCursor,
  encodeLeadFeedCursor,
  leadFeedLimit,
  safeLeadFeedTouch,
  validFeedSince,
} from '@/lib/ingest/leadFeed'
import { clientIp, rateLimit } from '@/lib/ingest/rateLimit'
import { notifyNewLead } from '@/lib/notify'
import { sendLeadConfirmation } from '@/lib/patient-email'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { validateLeadPayload, type LeadPayload, type Touch } from '@/lib/validate'

/**
 * The one door into the platform.
 *
 *   client landing page  ->  POST /api/v1/leads  ->  leads table
 *
 * Two rules make this multi-tenant-safe:
 *
 *  1. The organisation is resolved from the API key. An organization_id in the
 *     body is ignored, so a leaked page cannot write into another clinic.
 *  2. The service-role client is used deliberately, because a landing page has
 *     no user session. Every insert below sets organization_id explicitly.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * This route sends conversions to Meta (up to a 40 s run of the dispatcher, or a
 * single after() send). It sets its own limit instead of inheriting the project's:
 * Vercel's default is 300 s with Fluid Compute but shorter without it, and which
 * one a project has is a dashboard setting nobody reviews. 60 s is within every
 * plan's maximum.
 */
export const maxDuration = 60

const WINDOW_SECONDS = 60
const PER_IP_LIMIT = 20
const PER_KEY_LIMIT = 120

/** Postgres unique_violation - our (organization_id, event_id) index. */
const UNIQUE_VIOLATION = '23505'

const FEED_COLUMNS = [
  'id', 'created_at', 'name', 'phone_e164', 'email',
  'consent_privacy', 'consent_marketing', 'source', 'status', 'is_test',
  'source_system', 'source_lead_id', 'landing_page', 'referrer',
  'first_touch', 'last_touch', 'utm_source', 'utm_medium', 'utm_campaign',
  'utm_content', 'utm_term', 'campaign_id', 'adset_id', 'ad_id', 'qualification',
].join(',')

function pick(touch: Touch, key: string): string | null {
  const value = touch[key]
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 300) : null
}

/**
 * Tenant-scoped, read-only lead feed for a connected clinic system.
 *
 * The same API key used to report Zubite leads resolves the organisation here;
 * the caller cannot select a tenant. Raw click/match identifiers deliberately
 * stay in Clear Advance. Zubite gets the human-useful attribution needed for
 * its lead workspace, while Clear Advance remains the advertising boundary.
 */
export async function GET(req: NextRequest) {
  const ip = clientIp(req.headers)
  const ipLimit = rateLimit(`lead-feed-ip:${ip}`, 120, WINDOW_SECONDS)
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(ipLimit.retryAfterSeconds) } },
    )
  }

  const token = bearerToken(req.headers.get('authorization'))
  if (!token) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })

  const admin = createSupabaseAdminClient()
  const key = await resolveApiKey(admin, token)
  if (!key) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })

  const url = new URL(req.url)
  const rawCursor = url.searchParams.get('cursor')
  const cursor = decodeLeadFeedCursor(rawCursor)
  if (rawCursor && !cursor) {
    return NextResponse.json({ ok: false, error: 'invalid_cursor' }, { status: 400 })
  }
  const rawSince = url.searchParams.get('since')
  const since = validFeedSince(rawSince)
  if (rawSince && !since) {
    return NextResponse.json({ ok: false, error: 'invalid_since' }, { status: 400 })
  }

  const limit = leadFeedLimit(url.searchParams.get('limit'))
  let query = admin
    .from('leads')
    .select(FEED_COLUMNS)
    .eq('organization_id', key.organizationId)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(limit + 1)

  if (cursor) {
    query = query.or(
      `created_at.gt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.gt.${cursor.id})`,
    )
  } else if (since) {
    query = query.gte('created_at', since)
  }

  const { data, error } = await query
  if (error) {
    console.error('[lead-feed] query failed', {
      organization: key.organization.slug,
      code: error.code,
    })
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }

  const rows = (data ?? []) as unknown as Array<Record<string, unknown> & {
    id: string
    created_at: string
  }>
  const hasMore = rows.length > limit
  const selected = rows.slice(0, limit)
  const last = selected.at(-1)
  const nextCursor = last
    ? encodeLeadFeedCursor({ createdAt: last.created_at as string, id: last.id as string })
    : rawCursor

  const leads = selected.map((lead) => ({
    ...lead,
    first_touch: safeLeadFeedTouch(lead.first_touch),
    last_touch: safeLeadFeedTouch(lead.last_touch),
  }))

  await touchApiKey(admin, key.apiKeyId)
  return NextResponse.json({ ok: true, leads, next_cursor: nextCursor, has_more: hasMore })
}

export async function POST(req: NextRequest) {
  // Cheapest check first: an unauthenticated flood should not reach the database.
  const ip = clientIp(req.headers)
  const ipLimit = rateLimit(`ip:${ip}`, PER_IP_LIMIT, WINDOW_SECONDS)
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(ipLimit.retryAfterSeconds) } },
    )
  }

  const token = bearerToken(req.headers.get('authorization'))
  if (!token) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  const admin = createSupabaseAdminClient()
  const key = await resolveApiKey(admin, token)
  if (!key) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  const keyLimit = rateLimit(`key:${key.apiKeyId}`, PER_KEY_LIMIT, WINDOW_SECONDS)
  if (!keyLimit.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(keyLimit.retryAfterSeconds) } },
    )
  }

  let body: LeadPayload
  try {
    body = (await req.json()) as LeadPayload
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 })
  }

  const validated = validateLeadPayload(body, key.organization.default_phone_country)
  if (!validated.ok) {
    return NextResponse.json(
      { ok: false, error: validated.error, field: validated.field },
      { status: 400 },
    )
  }
  const lead = validated.lead
  const last = lead.last_touch

  // Recorded now, from the destination's own setting, and never revisited. If
  // this were derived later a real patient would become deletable the moment
  // someone toggled test mode, which is exactly the mistake worth designing out.
  const { data: destination } = await admin
    .from('integrations')
    .select('test_mode')
    .eq('organization_id', key.organizationId)
    .maybeSingle()

  // Where this enquiry came from, if another system owns it. Storing the pair is
  // what lets a later outcome find the lead by the id the CRM knows, and what
  // makes a re-forwarded enquiry link to the one patient instead of splitting
  // them in two. Dropped silently before, which made the reverse lookup dead
  // code that nobody would notice until an outcome went missing.
  const sourceSystem =
    typeof body?.source_system === 'string' && /^[a-z0-9_-]{1,32}$/.test(body.source_system)
      ? body.source_system
      : null
  const sourceLeadId =
    sourceSystem &&
    typeof body?.source_lead_id === 'string' &&
    body.source_lead_id.trim().length > 0 &&
    body.source_lead_id.length <= 200
      ? body.source_lead_id.trim()
      : null

  const row = {
    organization_id: key.organizationId,
    is_test: destination?.test_mode === true,
    source_system: sourceLeadId ? sourceSystem : null,
    source_lead_id: sourceLeadId,
    name: lead.name,
    phone_e164: lead.phone_e164,
    email: lead.email,
    consent_privacy: lead.consent_privacy,
    consent_marketing: lead.consent_marketing,
    source: 'landing_page',
    event_id: lead.event_id,
    landing_page: lead.landing_page,
    referrer: lead.referrer,
    first_touch: lead.first_touch,
    last_touch: last,
    utm_source: pick(last, 'utm_source'),
    utm_medium: pick(last, 'utm_medium'),
    utm_campaign: pick(last, 'utm_campaign'),
    utm_content: pick(last, 'utm_content'),
    utm_term: pick(last, 'utm_term'),
    campaign_id: pick(last, 'campaign_id'),
    adset_id: pick(last, 'adset_id'),
    ad_id: pick(last, 'ad_id'),
    // validateLeadPayload also strips these from touch JSON. The explicit
    // guards keep the final storage boundary obvious and defensive.
    fbclid: lead.consent_marketing ? pick(last, 'fbclid') : null,
    gclid: lead.consent_marketing ? pick(last, 'gclid') : null,
    wbraid: lead.consent_marketing ? pick(last, 'wbraid') : null,
    gbraid: lead.consent_marketing ? pick(last, 'gbraid') : null,
    fbp: lead.consent_marketing ? lead.fbp : null,
    fbc: lead.consent_marketing ? lead.fbc : null,
    qualification: lead.qualification,
  }

  const { data, error } = await admin.from('leads').insert(row).select('id').single()

  if (error) {
    // The landing page retries on timeout. A retry carries the same event_id, so
    // the second attempt lands here and must return the first lead, not a new one.
    if (error.code === UNIQUE_VIOLATION) {
      type ExistingLead = { id: string; qualification: Record<string, string> | null }
      let existing: ExistingLead | null = null
      if (lead.event_id) {
        const result = await admin
          .from('leads')
          .select('id, qualification')
          .eq('organization_id', key.organizationId)
          .eq('event_id', lead.event_id)
          .maybeSingle()
        existing = result.data as ExistingLead | null
      }
      // Older Zubite rows predate event_id but already carry this stable
      // external identity. A retry after a lost response must still recover
      // their Clear Advance id instead of failing forever on the unique index.
      if (!existing && sourceSystem && sourceLeadId) {
        const result = await admin
          .from('leads')
          .select('id, qualification')
          .eq('organization_id', key.organizationId)
          .eq('source_system', sourceSystem)
          .eq('source_lead_id', sourceLeadId)
          .maybeSingle()
        existing = result.data as ExistingLead | null
      }

      if (existing) {
        // A repeat post is not always a retry. A landing page may ask some of
        // its questions after the enquiry is already saved - answers a patient
        // would abandon if made to give them before leaving a phone number - and
        // re-post with the same event_id to attach them. Merging here is what
        // stops the idempotency check, which exists to protect the row, from
        // silently discarding them.
        //
        // Read-then-write rather than a jsonb || update, because the client
        // cannot express one. Two submissions racing could drop an answer; one
        // person filling one form in sequence cannot, and that is the only
        // caller this path has.
        if (lead.qualification) {
          const merged = {
            ...((existing.qualification as Record<string, string> | null) ?? {}),
            ...lead.qualification,
          }
          await admin
            .from('leads')
            .update({ qualification: merged })
            .eq('id', existing.id)
            .eq('organization_id', key.organizationId)
        }
        return NextResponse.json({ ok: true, lead_id: existing.id, deduplicated: true })
      }
    }

    // Log the tenant and the failure, never the patient's details.
    console.error('[leads] insert failed', {
      organization: key.organization.slug,
      code: error.code,
    })
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }

  await touchApiKey(admin, key.apiKeyId)

  // Awaited, not fire-and-forget: a serverless instance can be frozen the moment
  // the response is returned, and a notification nobody sent is worse than a
  // slightly slower 201. notifyNewLead never throws.
  // The patient's confirmation and the clinic's alert are independent: neither
  // throws, and one failing must not stop the other. Awaited for the same reason
  // the notification is - a serverless instance can be frozen on response.
  await sendLeadConfirmation({
    organization: key.organization,
    lead: { name: lead.name, email: lead.email, phone_e164: lead.phone_e164 },
  })

  await notifyNewLead({
    organization: key.organization,
    lead: {
      id: data.id,
      name: lead.name,
      phone_e164: lead.phone_e164,
      email: lead.email,
      utm_source: row.utm_source,
      utm_campaign: row.utm_campaign,
      qualification: lead.qualification,
    },
  })

  // Send only this lead's event after the response. The queue remains the
  // durable source of truth, so a failed or interrupted attempt is retried by
  // the scheduled dispatcher without making the form wait on Meta.
  if (lead.consent_marketing) {
    after(async () => {
      try {
        const { data: event, error: eventError } = await admin
          .from('tracking_events')
          .select('id')
          .eq('lead_id', data.id)
          .eq('event_name', 'lead_created')
          .maybeSingle()

        if (eventError) throw eventError
        if (event) await dispatchTrackingEvent(event.id, admin)
      } catch (err) {
        console.error(
          '[leads] immediate delivery failed',
          err instanceof Error ? err.message : err,
        )
      }
    })
  }

  return NextResponse.json({ ok: true, lead_id: data.id }, { status: 201 })
}
