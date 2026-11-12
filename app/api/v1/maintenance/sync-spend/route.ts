import { NextResponse, type NextRequest } from 'next/server'
import { hasBearerSecret } from '@/lib/cron-auth'
import { metaAdsReadToken } from '@/lib/env'
import { supabaseSpendStore, syncOrganizationSpend } from '@/lib/reporting/meta-spend'
import { daysBefore, localDate } from '@/lib/reporting/report'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Meta restates recent days, so each run overwrites the last week rather than
// appending yesterday. Seven days is the window Ads Manager figures still move in.
const TRAILING_DAYS = 7

/** Daily: refresh every reporting client's Meta campaign spend. */
export async function GET(req: NextRequest) {
  if (!hasBearerSecret(req, process.env.CRON_SECRET)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  try {
    const admin = createSupabaseAdminClient()
    const { data: orgs, error } = await admin
      .from('organizations')
      .select('id, slug, timezone, meta_ad_account_id')
      .eq('status', 'active')
      .not('meta_ad_account_id', 'is', null)
    if (error) throw error

    const store = supabaseSpendStore(admin)
    const token = metaAdsReadToken()
    const now = new Date()
    let ok = 0
    let failed = 0
    // One at a time: a handful of clients, and Meta rate-limits per token.
    for (const org of orgs ?? []) {
      const until = localDate(now, org.timezone)
      const outcome = await syncOrganizationSpend({
        store,
        organization: org,
        since: daysBefore(until, TRAILING_DAYS - 1),
        until,
        token,
      })
      if (outcome.status === 'ok') ok += 1
      else failed += 1
    }
    return NextResponse.json({ ok: true, synced: ok, failed })
  } catch (err) {
    console.error('[spend-sync] run failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}
