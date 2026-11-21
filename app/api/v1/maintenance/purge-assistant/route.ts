import { NextResponse, type NextRequest } from 'next/server'
import { hasBearerSecret } from '@/lib/cron-auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Remove assistant sessions after the documented 30-day window. */
export async function GET(req: NextRequest) {
  if (!hasBearerSecret(req, process.env.CRON_SECRET)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  try {
    const admin = createSupabaseAdminClient()
    const { data, error } = await admin.rpc('purge_expired_assistant_sessions')
    if (error) throw error
    const row = (Array.isArray(data) ? data[0] : data) as { o_purged?: number } | null

    return NextResponse.json({ ok: true, purged: Number(row?.o_purged ?? 0) })
  } catch (err) {
    console.error('[purge-assistant] run failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}
