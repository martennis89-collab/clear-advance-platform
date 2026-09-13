import { NextResponse, type NextRequest } from 'next/server'
import { bearerToken, resolveApiKey, touchApiKey } from '@/lib/ingest/apiKeys'
import { validateLeadContactUpdate } from '@/lib/ingest/leadUpdate'
import { clientIp, rateLimit } from '@/lib/ingest/rateLimit'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const limit = rateLimit(`lead-update-ip:${clientIp(req.headers)}`, 120, 60)
  if (!limit.allowed) {
    return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429 })
  }
  const token = bearerToken(req.headers.get('authorization'))
  if (!token) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  const admin = createSupabaseAdminClient()
  const key = await resolveApiKey(admin, token)
  if (!key) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 })
  }
  const parsed = validateLeadContactUpdate(body, key.organization.default_phone_country)
  if (!parsed.ok) {
    return NextResponse.json(
      { ok: false, error: 'invalid_input', field: parsed.field }, { status: 400 },
    )
  }
  const { id } = await context.params
  const { data, error } = await admin
    .from('leads')
    .update(parsed.update)
    .eq('id', id)
    .eq('organization_id', key.organizationId)
    .select('id')
    .maybeSingle()
  if (error) {
    console.error('[lead-update] write failed', { organization: key.organization.slug, code: error.code })
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
  if (!data) return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404 })
  await touchApiKey(admin, key.apiKeyId)
  return NextResponse.json({ ok: true, lead_id: data.id })
}
