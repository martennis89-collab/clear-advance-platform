import { NextResponse, type NextRequest } from 'next/server'
import { hasBearerSecret } from '@/lib/cron-auth'
import { dispatchDue } from '@/lib/newsletter/dispatch'
import { newsletterProvider, newsletterSendingEnabledInEnv, publicBaseUrl } from '@/lib/newsletter/provider'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * Send the newsletter issues that are due.
 *
 * NOT scheduled anywhere: vercel.json is unchanged. An issue is due at a time
 * of day, so this needs calling every few minutes, and from where is an open
 * decision in NEWSLETTER.md. And today it could send nothing even if it were
 * called: there is no provider (lib/newsletter/provider.ts).
 *
 * Service role, because a scheduled job has no user. Every query the dispatch
 * makes carries the organisation of the issue it is handling.
 */

export const runtime = 'nodejs'
export const maxDuration = 60
export const dynamic = 'force-dynamic'

async function run(req: NextRequest, expected: string | undefined) {
  if (!hasBearerSecret(req, expected)) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  try {
    const results = await dispatchDue(createSupabaseAdminClient(), {
      now: new Date().toISOString(),
      provider: newsletterProvider(),
      envOn: newsletterSendingEnabledInEnv(),
      baseUrl: publicBaseUrl(),
    })
    // Counts and codes only: this response ends up in a scheduler's log.
    return NextResponse.json({ ok: true, issues: results.map((r) => ({ outcome: r.outcome, blockers: r.blockers, accepted: r.accepted, failed: r.failed, excluded: r.excluded })) })
  } catch (err) {
    console.error('[newsletter] run failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

/** Vercel Cron invokes configured paths with GET + Authorization: Bearer CRON_SECRET. */
export async function GET(req: NextRequest) {
  return run(req, process.env.CRON_SECRET)
}

/** For Supabase Cron (pg_net) or a controlled manual run, with its own secret. */
export async function POST(req: NextRequest) {
  return run(req, process.env.NEWSLETTER_RUN_SECRET)
}
