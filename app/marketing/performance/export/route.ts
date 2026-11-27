import type { NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { PERFORMANCE_COLUMNS, adRows, campaignRows, clientRow, csvResponse, dayRows } from '@/lib/marketing/exports'
import { loadClientPerformance, resolvePeriod } from '@/lib/marketing/funnel'
import { list, log } from '@/lib/marketing/service'
import type { Client } from '@/lib/marketing/types'

export const dynamic = 'force-dynamic'

type Level = keyof typeof PERFORMANCE_COLUMNS
const LEVELS: Level[] = ['campaign', 'ad', 'day', 'client']

/**
 * Performance as a file, with the same client and period as the page:
 * by campaign, by ad, by day (delivery only: enquiries are counted by the day
 * they arrived, not by the day an ad ran), or one aggregate row per client.
 * Counts and sums only; nothing in it is about a person.
 */
export async function GET(request: NextRequest) {
  const context = await getMarketingContext()
  if (typeof context === 'string') return new Response('Not found', { status: 404 })
  const q = Object.fromEntries(request.nextUrl.searchParams) as Record<string, string | undefined>
  const level = LEVELS.find((l) => l === q.level) ?? 'campaign'
  const today = new Date().toISOString().slice(0, 10)
  const period = resolvePeriod(q, today)
  const { db } = context
  const clients = await list<Client>(db.from('mkt_clients').select('*').order('name'), 'clients')
  const header = [...PERFORMANCE_COLUMNS[level]]

  if (level === 'client') {
    // Each clinic is its own row: spend is never added up across clients, or across currencies.
    const chosen = clients.filter((c) => c.status !== 'archived' && c.kind === 'clinic')
    const all = await Promise.all(chosen.map((c) => loadClientPerformance(db, c, period.from, period.to)))
    if (context.can('write')) await log(db, 'performance.exported', {}, { level, from: period.from, to: period.to, clients: chosen.length })
    return csvResponse([header, ...all.map(clientRow)], `performance-by-client-${period.from}-${period.to}.csv`)
  }

  const client = clients.find((c) => c.code === q.client)
  if (!client) return new Response('Choose a client: these exports are for one client at a time.', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  const p = await loadClientPerformance(db, client, period.from, period.to)
  let rows: (string | number | null)[][]
  if (level === 'campaign') rows = campaignRows(p)
  else if (level === 'day') rows = dayRows(p)
  else {
    const conceptIds = [...new Set(p.ads.map((a) => a.ad.concept_id).filter((x): x is string => Boolean(x)))].slice(0, 500)
    const concepts = conceptIds.length ? await list<{ id: string; code: string }>(db.from('mkt_concepts').select('id, code').in('id', conceptIds), 'concepts') : []
    rows = adRows(p, new Map(p.campaigns.map((c) => [c.campaign.id, c.campaign.name])), new Map(concepts.map((c) => [c.id, c.code])))
  }
  if (context.can('write')) await log(db, 'performance.exported', { clientId: client.id }, { level, from: period.from, to: period.to, rows: rows.length })
  return csvResponse([header, ...rows], `performance-${client.code.toLowerCase()}-${level}-${period.from}-${period.to}.csv`)
}
