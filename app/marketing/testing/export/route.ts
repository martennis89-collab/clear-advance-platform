import type { NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { EXPERIMENT_COLUMNS, csvResponse, experimentRows } from '@/lib/marketing/exports'
import { list, log } from '@/lib/marketing/service'
import { EXPERIMENT_CATEGORIES, type Experiment } from '@/lib/marketing/types'
import { DESIGNS } from '../templates'

export const dynamic = 'force-dynamic'

/** The experiment history as a file, with the Testing lab's own filters (client, category, design). */
export async function GET(request: NextRequest) {
  const context = await getMarketingContext()
  if (typeof context === 'string') return new Response('Not found', { status: 404 })
  const q = request.nextUrl.searchParams
  const { db } = context
  const clients = await list<{ id: string; code: string }>(db.from('mkt_clients').select('id, code'), 'clients')
  const chosen = clients.find((c) => c.code === q.get('client'))
  const category = EXPERIMENT_CATEGORIES.find((c) => c === q.get('category'))
  const design = DESIGNS.find(([key]) => key === q.get('design'))?.[0]

  let query = db.from('mkt_experiments').select('*').order('created_at', { ascending: false }).limit(5000)
  if (chosen) query = query.eq('client_id', chosen.id)
  if (category) query = query.eq('category', category)
  if (design) query = query.eq('design', design)
  const experiments = await list<Experiment>(query, 'experiments')
  if (context.can('write')) await log(db, 'experiments.exported', { clientId: chosen?.id ?? null }, { rows: experiments.length, category: category ?? null, design: design ?? null })
  return csvResponse([[...EXPERIMENT_COLUMNS], ...experimentRows(experiments, new Map(clients.map((c) => [c.id, c.code])))],
    `experiments-${(chosen?.code ?? 'all').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`)
}
