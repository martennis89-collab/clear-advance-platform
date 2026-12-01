import { NextResponse, type NextRequest } from 'next/server'
import { dispatchDueEvents } from '@/lib/delivery/dispatch'
import { bearerToken, resolveApiKey, touchApiKey } from '@/lib/ingest/apiKeys'
import { validateOutcome } from '@/lib/ingest/outcome'
import { clientIp, rateLimit } from '@/lib/ingest/rateLimit'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * What happened to a lead, told to us by the clinic's own software.
 *
 *   Zubite  ->  POST /api/v1/outcomes  ->  appointment | sale  ->  (triggers)  ->  Meta
 *
 * The same two rules as lead ingestion. The organisation comes from the API key,
 * never from the body, so a leaked key cannot write into another clinic. And the
 * service role is used deliberately, because a CRM has no user session.
 *
 * What it writes is domain rows only. The conversion event and the lead's status
 * are derived by database triggers exactly as they are when a receptionist uses
 * the console, so there is one set of rules about what a fact means, not two.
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
const PER_IP_LIMIT = 60
const PER_KEY_LIMIT = 300
const UNIQUE_VIOLATION = '23505'

export async function POST(req: NextRequest) {
  const ip = clientIp(req.headers)
  const ipLimit = rateLimit(`outcome-ip:${ip}`, PER_IP_LIMIT, WINDOW_SECONDS)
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

  const keyLimit = rateLimit(`outcome-key:${key.apiKeyId}`, PER_KEY_LIMIT, WINDOW_SECONDS)
  if (!keyLimit.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(keyLimit.retryAfterSeconds) } },
    )
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 })
  }

  const parsed = validateOutcome(body)
  if (!parsed.ok) {
    // The caller is the clinic's own backend, not a stranger: naming the field
    // is the difference between a five-minute fix and an afternoon of guessing.
    return NextResponse.json(
      { ok: false, error: parsed.error, field: parsed.field },
      { status: 400 },
    )
  }
  const outcome = parsed.value

  // Resolve the lead within this organisation only. Both lookups are scoped by
  // organization_id, so a lead id belonging to another clinic simply is not found.
  const lookup = admin.from('leads').select('id').eq('organization_id', key.organizationId)
  const { data: lead } = outcome.lead_reference
    ? await lookup.eq('id', outcome.lead_reference).maybeSingle()
    : await lookup
        .eq('source_system', outcome.source_system)
        .eq('source_lead_id', outcome.source_lead_id!)
        .maybeSingle()

  if (!lead) return NextResponse.json({ ok: false, error: 'lead_not_found' }, { status: 404 })

  const table = outcome.outcome === 'sale' ? 'sales' : 'appointments'
  const source = { source_system: outcome.source_system, source_event_id: outcome.source_event_id }

  // Written as two explicit branches rather than one row object: a sale and an
  // appointment are different shapes, and a union of them defeats the typed
  // client's column checking, which is the thing keeping these honest.
  const written =
    outcome.outcome === 'sale'
      ? await admin
          .from('sales')
          .insert({
            organization_id: key.organizationId,
            lead_id: lead.id,
            amount_minor: outcome.amount_minor!,
            currency: outcome.currency!,
            occurred_at: outcome.occurred_at,
            note: outcome.note ?? null,
            ...source,
          })
          .select('id')
          .single()
      : await admin
          .from('appointments')
          .insert({
            organization_id: key.organizationId,
            lead_id: lead.id,
            scheduled_at: outcome.occurred_at,
            status: outcome.outcome === 'appointment_attended' ? 'attended' : 'scheduled',
            note: outcome.note ?? null,
            ...source,
          })
          .select('id')
          .single()

  let recordId = written.data?.id
  let deduplicated = false

  if (written.error) {
    if (written.error.code !== UNIQUE_VIOLATION) {
      console.error('[outcomes] write failed', {
        organization: key.organization.slug,
        outcome: outcome.outcome,
        code: written.error.code,
      })
      return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
    }
    // The retry that idempotency exists for. Hand back the record that already
    // exists rather than creating a second sale and a second Purchase.
    const { data: existing } = await admin
      .from(table)
      .select('id')
      .eq('organization_id', key.organizationId)
      .eq('source_system', outcome.source_system)
      .eq('source_event_id', outcome.source_event_id)
      .maybeSingle()
    if (!existing) return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
    recordId = existing.id
    deduplicated = true
  }

  await touchApiKey(admin, key.apiKeyId)

  // Awaited for the same reason as lead ingestion: a serverless instance can be
  // frozen the moment the response is returned. A destination being down must
  // never fail the write -- the row stays queued and the scheduled worker retries.
  if (!deduplicated) {
    try {
      await dispatchDueEvents(10, admin)
    } catch (err) {
      console.error('[outcomes] immediate dispatch failed', err)
    }
  }

  return NextResponse.json(
    { ok: true, outcome: outcome.outcome, id: recordId, deduplicated },
    { status: deduplicated ? 200 : 201 },
  )
}
