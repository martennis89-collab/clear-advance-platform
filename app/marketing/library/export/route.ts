import type { NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { CREATIVE_COLUMNS, creativeRows, csvResponse } from '@/lib/marketing/exports'
import { list, log } from '@/lib/marketing/service'
import { FORMATS, type Asset, type Treatment } from '@/lib/marketing/types'
import { ASSET_KINDS, ASSET_SOURCES, ASSET_STATUSES } from '../rules'

export const dynamic = 'force-dynamic'

/**
 * The creative inventory as a file, with the library's own filters. What each
 * creative is and where it stands; no file, no signed link, and for a patient
 * image only whether a consent reference is on file.
 */
export async function GET(request: NextRequest) {
  const context = await getMarketingContext()
  if (typeof context === 'string') return new Response('Not found', { status: 404 })
  const q = Object.fromEntries(request.nextUrl.searchParams) as Record<string, string | undefined>
  const { db } = context
  const [clients, treatments] = await Promise.all([
    list<{ id: string; code: string }>(db.from('mkt_clients').select('id, code'), 'clients'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
  ])
  const client = clients.find((c) => c.code === (q.client ?? '').toUpperCase())
  const treatment = treatments.find((t) => t.code === q.treatment)
  const status = ASSET_STATUSES.find((s) => s === q.status)
  const kind = q.kind && ASSET_KINDS[q.kind] ? q.kind : ''
  const format = q.format && FORMATS[q.format] ? q.format : ''
  const source = q.source && ASSET_SOURCES[q.source] ? q.source : ''
  const tag = (q.tag ?? '').trim().toLowerCase().slice(0, 40)
  const term = (q.q ?? '').replace(/[,()"'\\%*]/g, ' ').trim().slice(0, 80)

  // The same query as the page, without its page size.
  let query = db.from('mkt_assets').select('*').order('updated_at', { ascending: false }).limit(5000)
  if (q.client === 'master') query = query.is('client_id', null)
  else if (client) query = query.eq('client_id', client.id)
  if (treatment) query = query.eq('treatment_id', treatment.id)
  if (kind) query = query.eq('kind', kind)
  query = status ? query.eq('status', status) : query.neq('status', 'archived')
  if (format) query = query.eq('format', format)
  if (source) query = query.eq('source', source)
  if (tag) query = query.contains('tags', [tag])
  if (q.fav === '1') query = query.eq('favorite', true)
  if (term) query = query.or(`title.ilike.%${term}%,code.ilike.%${term}%`)
  const assets = await list<Asset>(query, 'assets')
  const conceptIds = [...new Set(assets.map((a) => a.concept_id).filter((x): x is string => Boolean(x)))].slice(0, 1000)
  const concepts = conceptIds.length ? await list<{ id: string; code: string }>(db.from('mkt_concepts').select('id, code').in('id', conceptIds), 'concepts') : []
  if (context.can('write')) await log(db, 'library.exported', { clientId: client?.id ?? null }, { rows: assets.length })
  return csvResponse([[...CREATIVE_COLUMNS], ...creativeRows(assets, new Map(clients.map((c) => [c.id, c.code])), new Map(concepts.map((c) => [c.id, c.code])))],
    `creatives-${(client?.code ?? (q.client === 'master' ? 'master' : 'all')).toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`)
}
