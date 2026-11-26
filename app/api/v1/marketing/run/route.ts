import { NextResponse, type NextRequest } from 'next/server'
import { hasBearerSecret } from '@/lib/cron-auth'
import { runAutomations } from '@/lib/marketing/automations'
import { lookbackDays, metaFromEnv } from '@/lib/marketing/integrations/meta'
import { syncMeta } from '@/lib/marketing/integrations/meta-sync'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * The Marketing OS worker: run the fixed automations and, when Meta is
 * configured, the incremental sync (the last MARKETING_META_LOOKBACK_DAYS
 * days, 7 by default, because Meta revises recent days) for every client that
 * has an ad account and has sync switched on.
 *
 * NOT scheduled anywhere: vercel.json is unchanged on purpose. How often this
 * runs, and from where, is the owner's decision. Until it is called, tasks are
 * not created on review dates and nothing syncs by itself; "Sync now" in the
 * Integration Centre still works by hand.
 *
 * Service role, because a scheduled job has no user. This is the one place in
 * the marketing module allowed to use it; every page and action runs as the
 * signed-in member of staff under row level security. Nothing here reads a
 * patient: mkt_ tables hold none, and the worker calls no CRM function.
 *
 * It reads from Meta and writes to our own tables. It sends nothing to Meta or
 * to anyone else.
 */

export const runtime = 'nodejs'
export const maxDuration = 300
export const dynamic = 'force-dynamic'

async function run(req: NextRequest) {
  if (!hasBearerSecret(req, process.env.MARKETING_RUN_SECRET ?? process.env.CRON_SECRET)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  try {
    const db = createSupabaseAdminClient()
    const today = new Date().toISOString().slice(0, 10)
    const rules = await runAutomations(db, today)

    const meta = metaFromEnv()
    const sync = { configured: Boolean(meta.provider), clients: 0, ok: 0, failed: 0, figures: 0 }
    if (meta.provider) {
      const { data, error } = await db.from('mkt_clients').select('id, code, status, meta_ad_account, meta_sync_enabled').not('meta_ad_account', 'is', null)
      if (error) throw new Error(`clients: ${error.code}`)
      const clients = (data ?? []) as { id: string; code: string; status: string; meta_ad_account: string | null; meta_sync_enabled: boolean | null }[]
      // Switched off for a client is off: the worker does not override an admin's choice.
      for (const client of clients.filter((c) => c.status !== 'archived' && c.meta_sync_enabled !== false)) {
        sync.clients++
        // One client's failure is recorded on its own run row and does not stop the next client.
        const result = await syncMeta(db, meta.provider, client, { mode: 'live', kind: 'sync', lookbackDays: lookbackDays(process.env), today, secrets: [meta.token] })
        if (result.status === 'ok') {
          sync.ok++
          sync.figures += result.stats?.figures_written ?? 0
        } else sync.failed++
      }
    }
    // Counts and codes only: this response ends up in a scheduler's log.
    return NextResponse.json({
      ok: true,
      rules: rules.map((r) => ({ code: r.code, enabled: r.enabled, ok: r.ok, due: r.planned, applied: r.applied })),
      sync,
    })
  } catch (err) {
    console.error('[marketing] run failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

/** Vercel Cron, if this is ever scheduled, calls with GET and Authorization: Bearer. */
export async function GET(req: NextRequest) {
  return run(req)
}

/** For Supabase Cron (pg_net) or a controlled manual run. */
export async function POST(req: NextRequest) {
  return run(req)
}
