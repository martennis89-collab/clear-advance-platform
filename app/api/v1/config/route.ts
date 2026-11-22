import { NextResponse, type NextRequest } from 'next/server'
import { bearerToken, resolveApiKey, touchApiKey } from '@/lib/ingest/apiKeys'
import { clientIp, rateLimit } from '@/lib/ingest/rateLimit'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * What a landing page needs to know about itself.
 *
 *   landing page  ->  GET /api/v1/config  ->  { meta_pixel_id }
 *
 * The point is that a client's landing page holds exactly one secret - its API
 * key - and everything else is set once in the console. Rotating a pixel no
 * longer means editing an environment variable and redeploying a page.
 *
 * Only values that are already public may appear in this response. A pixel id
 * ships to every visitor's browser anyway. The Conversions API token does not
 * and never will: the platform sends the server-side event itself, so the
 * landing page has no reason to hold a credential that can write conversions.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const WINDOW_SECONDS = 60
const PER_IP_LIMIT = 60

export async function GET(req: NextRequest) {
  const ip = clientIp(req.headers)
  const limit = rateLimit(`config:${ip}`, PER_IP_LIMIT, WINDOW_SECONDS)
  if (!limit.allowed) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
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

  const { data: integration, error: integrationError } = await admin
    .from('integrations')
    .select('meta_pixel_id, provider, enabled')
    .eq('organization_id', key.organizationId)
    .maybeSingle()

  // Whether the clinic runs a newsletter, so its form knows whether to offer
  // one. A missing table (migration 0036 not applied) reads as "no".
  const { data: newsletter } = await admin
    .from('newsletter_settings')
    .select('enabled')
    .eq('organization_id', key.organizationId)
    .maybeSingle()

  await touchApiKey(admin, key.apiKeyId)

  if (integrationError) {
    console.error('[config] integration lookup failed', integrationError.message)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }

  return NextResponse.json(
    {
      ok: true,
      client: key.organization.slug,
      // Null is a valid answer: a client with no destination yet still has a
      // working page, it just has no browser pixel to initialise.
      meta_pixel_id: integration?.enabled ? (integration.meta_pixel_id ?? null) : null,
      // Public by nature: it only decides whether an opt-in is shown. The
      // clinic's name for the wording comes from the same key.
      newsletter: { enabled: newsletter?.enabled === true, clinic_name: key.organization.name },
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
