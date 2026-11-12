import { NextResponse, type NextRequest } from 'next/server'
import { hasBearerSecret } from '@/lib/cron-auth'
import { sendMonthlyReportIfDue, type ReportSendStore } from '@/lib/monthly-report'
import { loadMonthlyReport } from '@/lib/reporting/report'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import type { SupabaseClient } from '@supabase/supabase-js'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

function sendStore(db: SupabaseClient): ReportSendStore {
  return {
    async claim(organizationId, month, recipient) {
      const { error } = await db
        .from('report_sends')
        .insert({ organization_id: organizationId, report_month: `${month}-01`, recipient })
      if (!error) return true
      if (error.code === '23505') return false
      throw error
    },
    async release(organizationId, month) {
      await db.from('report_sends').delete().eq('organization_id', organizationId).eq('report_month', `${month}-01`)
    },
  }
}

/**
 * Daily, but it only sends in the window after the 9th (lib/monthly-report.ts),
 * once per client per month. Running daily is what makes a missed day harmless.
 */
export async function GET(req: NextRequest) {
  if (!hasBearerSecret(req, process.env.CRON_SECRET)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  try {
    const admin = createSupabaseAdminClient()
    const { data: orgs, error } = await admin
      .from('organizations')
      .select('id, slug, name, locale, currency, timezone, report_email, meta_ad_account_id')
      .eq('status', 'active')
      .not('meta_ad_account_id', 'is', null)
      .not('report_email', 'is', null)
    if (error) throw error

    const store = sendStore(admin)
    const baseUrl = process.env.APP_BASE_URL ?? ''
    const now = new Date()
    const tally: Record<string, number> = {}
    for (const organization of orgs ?? []) {
      const result = await sendMonthlyReportIfDue({
        store,
        organization,
        now,
        baseUrl,
        loadReport: (month) => loadMonthlyReport(admin, organization, month),
      })
      tally[result] = (tally[result] ?? 0) + 1
    }
    return NextResponse.json({ ok: true, ...tally })
  } catch (err) {
    console.error('[monthly-report] run failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}
