import { NextResponse, type NextRequest } from 'next/server'
import { hasBearerSecret } from '@/lib/cron-auth'
import { runDue } from '@/lib/followups/worker'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * Run the follow-up worker once: notice what changed, then do what is due.
 *
 * Called on a schedule, like /api/v1/dispatch. NOT yet scheduled anywhere:
 * vercel.json carries only daily jobs, and a follow-up step is due at a time of
 * day (a reminder the morning before, nothing during quiet hours), so a daily
 * run cannot do this job. How often to call this, and from where, is a decision
 * recorded as open in FOLLOWUPS.md. Until it is made, the clinic's "Today"
 * screen keeps tasks and outcomes up to date and nothing is sent.
 *
 * Service role, because a scheduled job has no user. The worker scopes every
 * query by the organisation of the step it is handling.
 *
 * Whether anything is actually sent is not decided here. See
 * lib/followups/provider.ts (FOLLOWUP_SENDING) and sequences.ts (sendBlockedBy).
 */

export const runtime = 'nodejs'
export const maxDuration = 60
export const dynamic = 'force-dynamic'

const MAX_BATCH = 100
// A step is a dozen small queries. Twenty-five of them fit comfortably inside maxDuration.
const DEFAULT_BATCH = 25

async function run(req: NextRequest, expected: string | undefined) {
  if (!hasBearerSecret(req, expected)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  const requested = Number(req.nextUrl.searchParams.get('batch') ?? DEFAULT_BATCH)
  const batch = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), MAX_BATCH) : DEFAULT_BATCH

  try {
    const result = await runDue(createSupabaseAdminClient(), { batch })
    // Counts only: this response is read by a scheduler and ends up in its log.
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    console.error('[followups] run failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

/** Vercel Cron invokes configured paths with GET + Authorization: Bearer CRON_SECRET. */
export async function GET(req: NextRequest) {
  return run(req, process.env.CRON_SECRET)
}

/** For Supabase Cron (pg_net) or a controlled manual run, with its own secret. */
export async function POST(req: NextRequest) {
  return run(req, process.env.FOLLOWUP_RUN_SECRET)
}
