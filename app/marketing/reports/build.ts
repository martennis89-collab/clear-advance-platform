import { addDays, dataWarnings, groupLines, loadClientPerformance, type ClientPerformance, type Line } from '@/lib/marketing/funnel'
import { bottleneck, maturityNote, type Delivery, type Outcomes } from '@/lib/marketing/metrics'
import { getSettings, list, type Db } from '@/lib/marketing/service'
import { CAMPAIGN_STATUS_LABELS, type Client, type Concept, type DataSource, type Experiment } from '@/lib/marketing/types'
import type { FrozenEvaluation } from '../testing/figures'

/**
 * What a report is made of. `buildReportContent` reads the figures once and
 * returns a plain object that is stored with the report; the report page
 * renders that object and never queries figures again. A report therefore
 * says what was known on the day it was drawn up, with the date, the sources
 * and what was missing - and does not change when the data later does.
 *
 * Counts and sums only. Nothing about a person is read to build it.
 */

export interface ReportRow {
  name: string
  detail: string | null
  sources: DataSource[]
  spend: number; impressions: number; clicks: number
  /** Null: not available (no CRM, or no identifier to match by). */
  leads: number | null; qualified: number | null; booked: number | null; attended: number | null; won: number | null
}

export interface ReportExperiment {
  id: string; title: string; category: string; design: string; evidence_status: string | null; confidence: string | null
  result: string | null; decision: string | null; learning: string | null; evaluated_at: string | null
  variants: { label: string; is_control: boolean; spend: number; impressions: number; leads: number | null; qualified: number | null; booked: number | null }[]
}

export interface ReportContent {
  version: 1
  generated_at: string
  scope: 'client' | 'internal'
  client: { code: string; name: string; currency: string } | null
  period: { from: string; to: string }
  crm: ClientPerformance['crm'] | null
  metrics: Record<string, number | null>
  delivery: Delivery | null
  outcomes: Outcomes | null
  attributed_leads: number | null
  fees: { included: boolean; confirmed: boolean; retainer: number; fee_per_booking: number }
  sources: DataSource[]
  source_counts: Record<DataSource, number>
  latest_day: string | null
  warnings: string[]
  maturity: string | null
  bottleneck: { stage: string; text: string } | null
  campaigns_active: { name: string; status: string; platform: string }[]
  campaigns: ReportRow[]
  creatives: ReportRow[]
  unattributed: { no_identifier: number; unknown_identifier: number } | null
  experiments: ReportExperiment[]
  /** Internal reports only: one aggregate row per client. */
  clients: (ReportRow & { currency: string; crm: ClientPerformance['crm'] })[]
}

export const COMMENTARY_FIELDS: [string, string, string][] = [
  ['summary', 'Summary', 'Two or three sentences a clinic owner can read in the lift.'],
  ['learned', 'What we learned', 'What the period taught us, in plain words. Say how sure we are.'],
  ['bottleneck', 'The current bottleneck', 'Where the funnel is losing most, and whose it is to fix.'],
  ['next_changes', 'What we are changing next', 'Concrete changes for the coming period.'],
]

const row = (name: string, detail: string | null, line: Line, matchable = true): ReportRow => {
  const o = matchable ? line.outcomes : null
  return {
    name, detail, sources: line.sources, spend: line.delivery.spend, impressions: line.delivery.impressions, clicks: line.delivery.clicks,
    leads: o?.leads ?? null, qualified: o?.qualified ?? null, booked: o?.booked ?? null, attended: o?.attended ?? null, won: o?.won ?? null,
  }
}

async function experimentsIn(db: Db, clientId: string | null, from: string, to: string): Promise<ReportExperiment[]> {
  let query = db.from('mkt_experiments').select('*').eq('status', 'completed').gte('evaluated_at', `${from}T00:00:00Z`).lt('evaluated_at', `${addDays(to, 1)}T00:00:00Z`).order('evaluated_at').limit(100)
  if (clientId) query = query.eq('client_id', clientId)
  const rows = await list<Experiment>(query, 'experiments')
  return rows.map((e) => ({
    id: e.id, title: e.title, category: e.category, design: e.design, evidence_status: e.evidence_status, confidence: e.confidence,
    result: e.result, decision: e.decision, learning: e.learning, evaluated_at: e.evaluated_at,
    variants: ((e.evaluation as FrozenEvaluation | null)?.variants ?? []).map((v) => ({
      label: v.label, is_control: v.is_control, spend: v.delivery.spend, impressions: v.delivery.impressions,
      leads: v.outcomes?.leads ?? null, qualified: v.outcomes?.qualified ?? null, booked: v.outcomes?.booked ?? null,
    })),
  }))
}

const BLANK: Pick<ReportContent, 'campaigns_active' | 'campaigns' | 'creatives' | 'clients' | 'unattributed' | 'bottleneck'> = {
  campaigns_active: [], campaigns: [], creatives: [], clients: [], unattributed: null, bottleneck: null,
}

export async function buildReportContent(db: Db, client: Client | null, from: string, to: string, now: string): Promise<ReportContent> {
  const today = now.slice(0, 10)
  const maturity = maturityNote(to, today)
  const experiments = await experimentsIn(db, client?.id ?? null, from, to)

  if (!client) {
    const clients = await list<Client>(db.from('mkt_clients').select('*').in('status', ['active', 'onboarding', 'paused']).eq('kind', 'clinic').order('name'), 'clients')
    const all = await Promise.all(clients.map((c) => loadClientPerformance(db, c, from, to)))
    const sources = [...new Set(all.flatMap((p) => p.sources))].sort()
    const counts: Record<DataSource, number> = { manual: 0, import: 0, sync: 0 }
    for (const p of all) for (const s of ['manual', 'import', 'sync'] as const) counts[s] += p.sourceCounts[s]
    const noCrm = all.filter((p) => !p.hasCrm).length
    const noDelivery = all.filter((p) => !p.rows.length).length
    return {
      ...BLANK, version: 1, generated_at: now, scope: 'internal', client: null, period: { from, to }, crm: null,
      metrics: {}, delivery: null, outcomes: null, attributed_leads: null,
      fees: { included: false, confirmed: false, retainer: 0, fee_per_booking: 0 },
      sources, source_counts: counts,
      latest_day: all.reduce<string | null>((latest, p) => (p.latestDay && (!latest || p.latestDay > latest) ? p.latestDay : latest), null),
      warnings: [
        'Clinics differ in market, budget, offer, follow-up and attribution completeness. The rows are not comparable as a league table and are not benchmarks.',
        noCrm ? `${noCrm} client${noCrm === 1 ? ' has' : 's have'} no CRM figures; their outcomes are not available, not zero.` : '',
        noDelivery ? `${noDelivery} client${noDelivery === 1 ? ' has' : 's have'} no delivery data on file for the period.` : '',
        new Set(clients.map((c) => c.currency)).size > 1 ? 'Clients bill in different currencies; spend is shown per client and is not added up.' : '',
      ].filter(Boolean),
      maturity, experiments,
      clients: all.map((p) => ({ ...row(p.client.name, p.client.code, p), currency: p.client.currency, crm: p.crm })),
    }
  }

  const [p, settings] = await Promise.all([loadClientPerformance(db, client, from, to), getSettings(db)])
  const adLines = p.ads.filter((a) => a.hasData)
  const conceptIds = [...new Set(adLines.map((a) => a.ad.concept_id).filter((x): x is string => Boolean(x)))].slice(0, 300)
  const concepts = conceptIds.length ? await list<Pick<Concept, 'id' | 'code' | 'title'>>(db.from('mkt_concepts').select('id, code, title').in('id', conceptIds), 'concepts') : []
  const byConcept = groupLines(adLines, (l) => l.ad.concept_id)
  const creatives = [...byConcept.groups].map(([id, line]) => {
    const c = concepts.find((x) => x.id === id)
    return row(c ? c.title : 'Concept no longer on file', c?.code ?? null, line, line.members.some((m) => m.ad.external_id))
  })
  if (byConcept.unclassified) creatives.push(row('Ads not yet linked to a concept', null, byConcept.unclassified, byConcept.unclassified.members.some((m) => m.ad.external_id)))

  return {
    ...BLANK, version: 1, generated_at: now, scope: 'client',
    client: { code: client.code, name: client.name, currency: client.currency },
    period: { from, to }, crm: p.crm, metrics: p.metrics, delivery: p.delivery, outcomes: p.outcomes,
    attributed_leads: p.attributed?.leads ?? null,
    fees: { included: p.fees !== null, confirmed: client.commercial_confirmed, retainer: p.fees?.retainer ?? 0, fee_per_booking: p.fees?.feePerBooking ?? 0 },
    sources: p.sources, source_counts: p.sourceCounts, latest_day: p.latestDay,
    warnings: dataWarnings(p), maturity,
    bottleneck: bottleneck(p.metrics, settings.thresholds ?? {}),
    // "Active" means the plan says so; whether its ads were delivering is what the figures show.
    campaigns_active: p.campaigns.filter((c) => c.campaign.status === 'published' || c.rows.length > 0).map((c) => ({ name: c.campaign.name, status: c.campaign.status, platform: c.campaign.platform })),
    campaigns: p.campaigns.filter((c) => c.hasData).map((c) => row(c.campaign.name, (CAMPAIGN_STATUS_LABELS[c.campaign.status] ?? c.campaign.status).toLowerCase(), c)).sort((a, b) => b.spend - a.spend),
    creatives: creatives.sort((a, b) => b.spend - a.spend),
    unattributed: p.unattributed ? { no_identifier: p.unattributed.noIdentifier.leads, unknown_identifier: p.unattributed.unknownIdentifier.leads } : null,
    experiments,
  }
}

/** Tolerant reader: a report written by an earlier build may lack a field, and a page must not fall over on its own history. */
export function readContent(raw: unknown): ReportContent | null {
  const c = raw as Partial<ReportContent> | null
  if (!c || typeof c !== 'object' || !c.period || !c.generated_at) return null
  return {
    ...BLANK, version: 1, scope: c.client ? 'client' : 'internal', client: null, crm: null, metrics: {}, delivery: null, outcomes: null, attributed_leads: null,
    fees: { included: false, confirmed: false, retainer: 0, fee_per_booking: 0 }, sources: [], source_counts: { manual: 0, import: 0, sync: 0 }, latest_day: null,
    warnings: [], maturity: null, experiments: [], ...c,
  } as ReportContent
}
