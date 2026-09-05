import { NextResponse, type NextRequest } from 'next/server'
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
export const dynamic = 'force-dynamic'

const MAX_BATCH = 200

function authorised(req: NextRequest): boolean {
  const expected = process.env.DISPATCH_SECRET
  if (!expected) return false

  const header = req.headers.get('authorization') ?? ''
  const presented = /^Bearer\s+(.+)$/i.exec(header.trim())?.[1]?.trim()
  // Vercel Cron sends its own header; accept either.
  const cron = req.headers.get('x-vercel-cron-signature')
  return presented === expected || cron === expected
}

export async function POST(req: NextRequest) {
  if (!authorised(req)) {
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
