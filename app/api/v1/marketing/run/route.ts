import { NextResponse, type NextRequest } from 'next/server'
import { hasBearerSecret } from '@/lib/cron-auth'
import { UnknownJobError, runJobs } from '@/lib/marketing/jobs'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * The Marketing OS worker: run every scheduled job that is due
 * (lib/marketing/jobs.ts) - the fixed automations, the read-only Meta sync,
 * the daily reminders and the integration checks - each on the schedule
 * stored in mkt_automations and editable on Settings > Automations.
 *
 * What calls it: pg_cron, every 15 minutes, through app.marketing_run_from_cron()
 * (migration 0039), once a person has stored the URL and the bearer secret in
 * Vault AND created the schedule (docs/marketing/RELEASE.md). The migration
 * creates neither, so until someone does, nothing calls this and nothing runs
 * by itself. vercel.json has no entry for it on purpose.
 *
 *   ?job=<code>  run that one job now, whether or not it is due (its switch,
 *                its connection and the claim still apply)
 *   ?dry=1       report what is due and what would run; write nothing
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
  const params = req.nextUrl.searchParams
  const only = params.get('job')?.trim() || undefined
  if (only !== undefined && !/^[a-z0-9_]{1,64}$/.test(only)) return NextResponse.json({ ok: false, error: 'unknown_job' }, { status: 404 })
  try {
    const reports = await runJobs(createSupabaseAdminClient(), { only, dryRun: params.get('dry') === '1' })
    // Status, counts and codes only: this response ends up in a scheduler's log.
    return NextResponse.json({
      ok: true,
      dry: params.get('dry') === '1',
      jobs: reports.map((r) => ({ code: r.code, kind: r.kind, status: r.status, result: r.result, next_due_at: r.next_due_at, duration_ms: r.duration_ms ?? null })),
    })
  } catch (err) {
    if (err instanceof UnknownJobError) return NextResponse.json({ ok: false, error: 'unknown_job' }, { status: 404 })
    console.error('[marketing] run failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

/** For a controlled manual run, or Vercel Cron should that ever be chosen. */
export async function GET(req: NextRequest) {
  return run(req)
}

/** What pg_net (Supabase Cron) sends. */
export async function POST(req: NextRequest) {
  return run(req)
}
