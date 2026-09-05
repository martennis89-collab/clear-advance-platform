import { NextResponse, type NextRequest } from 'next/server'
import { hasBearerSecret } from '@/lib/cron-auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Remove consented advertising identifiers after the documented 90-day window. */
export async function GET(req: NextRequest) {
  if (!hasBearerSecret(req, process.env.CRON_SECRET)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  try {
    const admin = createSupabaseAdminClient()
    const { data, error } = await admin.rpc('purge_expired_ad_identity')
    if (error) throw error

    return NextResponse.json({ ok: true, purged: Number(data ?? 0) })
  } catch (err) {
    console.error('[purge-attribution] run failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}
