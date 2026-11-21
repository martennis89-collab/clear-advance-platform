import { NextResponse, type NextRequest } from 'next/server'
import { publicConfig, type AssistantRow } from '@/lib/assistant/config'
import { openPreviewSession } from '@/lib/assistant/http'
import { getSessionUser } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { createSupabaseServerClient } from '@/lib/supabase/server'

/**
 * Preview sessions for the operator's test page.
 *
 * A preview can read draft knowledge and works while the assistant is still
 * disabled, so who may open one is decided here, by the signed-in user, and
 * not by anything the widget sends. The /admin layout guard does not cover
 * route handlers; this one checks for itself.
 */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const hidden = () => NextResponse.json({ ok: false, error: 'not_found' }, { status: 404 })

async function assistantFor(slug: string, service: string | null): Promise<AssistantRow & { organization_name: string } | null> {
  const session = await getSessionUser()
  if (!session?.profile?.is_platform_admin || session.mustChangePassword) return null

  // Read as the signed-in user: RLS agrees, or returns nothing.
  const supabase = await createSupabaseServerClient()
  const { data: organization } = await supabase
    .from('organizations')
    .select('id, name')
    .eq('slug', slug)
    .maybeSingle()
  if (!organization) return null
  let query = supabase.from('assistants').select('*').eq('organization_id', organization.id)
  if (service) query = query.eq('service', service)
  const { data } = await query.limit(1).maybeSingle()
  return data ? { ...(data as AssistantRow), organization_name: organization.name } : null
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const assistant = await assistantFor(slug, new URL(req.url).searchParams.get('service'))
  if (!assistant) return hidden()
  return NextResponse.json(
    { ok: true, config: publicConfig(assistant, assistant.organization_name) },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const assistant = await assistantFor(slug, new URL(req.url).searchParams.get('service'))
  if (!assistant) return hidden()
  return openPreviewSession(createSupabaseAdminClient(), {
    organizationId: assistant.organization_id,
    service: assistant.service,
  })
}
