import type { NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { RESEARCH_COLUMNS, csvResponse, researchRows } from '@/lib/marketing/exports'
import { list, log } from '@/lib/marketing/service'
import type { Research, Treatment } from '@/lib/marketing/types'
import { RESEARCH_KINDS, RESEARCH_STATUSES, platformKey } from '../fields'

export const dynamic = 'force-dynamic'

/** The research notebook as a file, with the research page's own filters. Public material and the team's notes on it. */
export async function GET(request: NextRequest) {
  const context = await getMarketingContext()
  if (typeof context === 'string') return new Response('Not found', { status: 404 })
  const q = Object.fromEntries(request.nextUrl.searchParams) as Record<string, string | undefined>
  const { db } = context
  const treatments = await list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments')
  const treatment = treatments.find((t) => t.code === q.treatment)
  const status = RESEARCH_STATUSES.find((s) => s === q.status)
  const kind = q.kind && RESEARCH_KINDS[q.kind] ? q.kind : ''
  const country = (q.country ?? '').trim().slice(0, 60)
  const platform = platformKey(q.platform) ?? ''
  const term = (q.q ?? '').replace(/[,()"'\\%*]/g, ' ').trim().slice(0, 80)

  // The same query as the page, without its page size.
  let query = db.from('mkt_research').select('*').order('created_at', { ascending: false }).limit(5000)
  if (country) query = query.ilike('country', country.replace(/[%_\\]/g, ' '))
  if (treatment) query = query.eq('treatment_id', treatment.id)
  if (platform) query = query.eq('platform', platform)
  if (kind) query = query.eq('kind', kind)
  query = status ? query.eq('status', status) : query.neq('status', 'archived')
  if (term) query = query.or(`advertiser.ilike.%${term}%,headline.ilike.%${term}%,copy.ilike.%${term}%,notes.ilike.%${term}%`)
  const records = await list<Research>(query, 'research')
  if (context.can('write')) await log(db, 'research.exported', {}, { rows: records.length })
  return csvResponse([[...RESEARCH_COLUMNS], ...researchRows(records, new Map(treatments.map((t) => [t.id, t.code])))], `research-${new Date().toISOString().slice(0, 10)}.csv`)
}
