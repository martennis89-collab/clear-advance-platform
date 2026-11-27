import { NextResponse, type NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { hrefFor } from '@/lib/marketing/links'

export const dynamic = 'force-dynamic'

/**
 * Search for the command palette. Runs as the signed-in person: mkt_search is
 * security invoker, so row level security on each table decides what comes
 * back. Someone who is not marketing staff gets a 404 and no hint.
 */
export async function GET(request: NextRequest) {
  const context = await getMarketingContext()
  if (typeof context === 'string') return new NextResponse(null, { status: 404 })
  const q = (request.nextUrl.searchParams.get('q') ?? '').slice(0, 80)
  if (q.trim().length < 2) return NextResponse.json({ hits: [] })
  const { data, error } = await context.db.rpc('mkt_search', { q })
  if (error) return NextResponse.json({ hits: [] }, { status: 500 })
  const hits = ((data ?? []) as { kind: string; id: string; title: string; subtitle: string | null; ref: string | null }[]).map((row) => ({
    kind: row.kind, title: row.title.slice(0, 140), subtitle: row.subtitle, href: hrefFor(row.kind, row.id, row.ref),
  }))
  return NextResponse.json({ hits })
}
