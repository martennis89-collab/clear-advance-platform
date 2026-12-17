import { after, NextResponse, type NextRequest } from 'next/server'
import { bearerToken, resolveApiKey, touchApiKey } from '@/lib/ingest/apiKeys'
import {
  decodeLeadFeedCursor,
  encodeLeadFeedCursor,
  leadFeedLimit,
  safeLeadFeedTouch,
  validFeedSince,
} from '@/lib/ingest/leadFeed'
import { clientIp, rateLimit } from '@/lib/ingest/rateLimit'
import { createLead, deliverLeadCreated } from '@/lib/leads/create'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import type { LeadPayload } from '@/lib/validate'

/**
 * The one door into the platform.
 *
 *   client landing page  ->  POST /api/v1/leads  ->  leads table
 *
 * Authentication, rate limiting and the response shape live here. What a lead
 * IS - validation, idempotency, emails - lives in lib/leads/create.ts, shared
 * with the chat assistant so the two can never disagree.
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

const FEED_COLUMNS = [
  'id', 'created_at', 'name', 'phone_e164', 'email',
  'consent_privacy', 'consent_marketing', 'source', 'status', 'is_test',
  'source_system', 'source_lead_id', 'landing_page', 'referrer',
  'first_touch', 'last_touch', 'utm_source', 'utm_medium', 'utm_campaign',
  'utm_content', 'utm_term', 'campaign_id', 'adset_id', 'ad_id', 'qualification',
].join(',')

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

  const result = await createLead(admin, {
    organizationId: key.organizationId,
    organization: key.organization,
    body,
  })

  if (!result.ok) {
    if (result.kind === 'invalid_input') {
      return NextResponse.json(
        { ok: false, error: 'invalid_input', field: result.field },
        { status: 400 },
      )
    }
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }

  if (result.deduplicated) {
    return NextResponse.json({ ok: true, lead_id: result.leadId, deduplicated: true })
  }

  await touchApiKey(admin, key.apiKeyId)

  // Send only this lead's event after the response. The queue remains the
  // durable source of truth, so a failed or interrupted attempt is retried by
  // the scheduled dispatcher without making the form wait on Meta.
  if (result.consentMarketing) {
    after(() => deliverLeadCreated(admin, result.leadId))
  }

  return NextResponse.json({ ok: true, lead_id: result.leadId }, { status: 201 })
}
