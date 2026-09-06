import { NextResponse, type NextRequest } from 'next/server'
import { hasBearerSecret } from '@/lib/cron-auth'
import { dispatchDueEvents } from '@/lib/delivery/dispatch'

/**
 * Drain the delivery queue.
 *
 * Called on a schedule - a Vercel Cron entry, or `npm run dispatch` locally.
 * Deliberately not triggered inline by the pipeline: a receptionist marking an
 * appointment attended should not wait on an HTTP call to Stape, nor see an
 * error when Stape is having a bad afternoon.
 */

export const runtime = 'nodejs'
export const maxDuration = 60
export const dynamic = 'force-dynamic'

const MAX_BATCH = 200

async function drain(req: NextRequest, expected: string | undefined) {
  if (!hasBearerSecret(req, expected)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  const requested = Number(req.nextUrl.searchParams.get('batch') ?? '50')
  const batch = Number.isFinite(requested)
    ? Math.min(Math.max(Math.trunc(requested), 1), MAX_BATCH)
    : 50

  try {
    const result = await dispatchDueEvents(batch)
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    console.error('[dispatch] run failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false, error: 'server_error' }, { status: 500 })
  }
}

/** Vercel Cron invokes configured paths with GET + Authorization: Bearer CRON_SECRET. */
export async function GET(req: NextRequest) {
  return drain(req, process.env.CRON_SECRET)
}

/** Kept separately for controlled manual queue drains and verification scripts. */
export async function POST(req: NextRequest) {
  return drain(req, process.env.DISPATCH_SECRET)
}
