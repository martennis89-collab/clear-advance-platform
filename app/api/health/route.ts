import { NextResponse } from 'next/server'
import { checkDatabase } from '@/lib/health'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Liveness plus database reachability, for an uptime monitor. 200 when the
 * database answered, 503 when it did not. The body says which, and nothing
 * else: this endpoint is public.
 */
export async function GET() {
  const database = await checkDatabase()
  return NextResponse.json(
    { ok: database.ok, service: 'clear-advance-platform', database: database.ok ? 'ok' : 'unavailable' },
    { status: database.ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  )
}
