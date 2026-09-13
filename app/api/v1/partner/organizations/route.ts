import { NextResponse, type NextRequest } from 'next/server'
import { generateApiKey } from '@/lib/ingest/apiKeys'
import { partnerBearerToken, resolvePartnerKey, touchPartnerKey } from '@/lib/ingest/partnerKeys'
import { partnerOrganizationSlug, validateProvisionRequest } from '@/lib/ingest/partnerProvision'
import { clientIp, rateLimit } from '@/lib/ingest/rateLimit'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * POST /api/v1/partner/organizations
 *
 *   Zubite  ->  { external_ref, name }  ->  organisation + ingestion key
 *
 * A partner enrols one of its own clients. The organisation is found by the
 * partner's reference or created with fixed settings, and a fresh ingestion key
 * is issued every time, revoking the previous one this partner minted. Calling
 * twice is safe and is how a partner recovers from a lost response.
 *
 * The response carries a live credential, so it is never cached and the key is
 * never logged.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }
const UNIQUE_VIOLATION = '23505'

export async function POST(req: NextRequest) {
  const ipLimit = rateLimit(`partner-ip:${clientIp(req.headers)}`, 30, 60)
  if (!ipLimit.allowed) {
    return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429, headers: NO_STORE })
  }

  const token = partnerBearerToken(req.headers.get('authorization'))
  if (!token) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401, headers: NO_STORE })
  const admin = createSupabaseAdminClient()
  const partner = await resolvePartnerKey(admin, token)
  if (!partner) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401, headers: NO_STORE })

  const keyLimit = rateLimit(`partner-key:${partner.partnerKeyId}`, 60, 60)
  if (!keyLimit.allowed) {
    return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429, headers: NO_STORE })
  }

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400, headers: NO_STORE })
  }
  const parsed = validateProvisionRequest(body)
  if (!parsed.ok) {
    return NextResponse.json(
      { ok: false, error: 'invalid_input', field: parsed.field }, { status: 400, headers: NO_STORE },
    )
  }

  const { externalRef, name } = parsed.value
  const ingestion = generateApiKey()
  const { data, error } = await admin.rpc('partner_provision_organization', {
    p_partner_id: partner.partnerId,
    p_external_ref: externalRef,
    p_name: name,
    p_slug: partnerOrganizationSlug(partner.partnerSlug, externalRef, name),
    p_key_name: partner.partnerName,
    p_key_prefix: ingestion.prefix,
    p_key_hash: ingestion.hash,
  })

  if (error) {
    console.error('[partner-provision] failed', { partner: partner.partnerSlug, code: error.code })
    return error.code === UNIQUE_VIOLATION
      ? NextResponse.json({ ok: false, error: 'slug_conflict' }, { status: 409, headers: NO_STORE })
      : NextResponse.json({ ok: false, error: 'server_error' }, { status: 500, headers: NO_STORE })
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | { r_organization_id: string; r_slug: string; r_created: boolean }
    | undefined
  if (!row) {
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500, headers: NO_STORE })
  }

  await touchPartnerKey(admin, partner.partnerKeyId)
  return NextResponse.json(
    {
      ok: true,
      organization: { id: row.r_organization_id, slug: row.r_slug },
      created: row.r_created,
      api_key: ingestion.key,
    },
    { status: row.r_created ? 201 : 200, headers: NO_STORE },
  )
}
