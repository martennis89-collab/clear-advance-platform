import { toCsv } from './csv'
import type { AdLine, CampaignLine, ClientPerformance, Line } from './funnel'
import type { Asset, Experiment, Research } from './types'

/**
 * The CSV exports: one header list and one row builder per export, pure, so
 * that what a file can contain is written down in one place and tested.
 *
 * Nothing here is about a person. Outcome columns are counts of enquiries
 * from the count-only CRM function, and every rate column says in its name
 * what it is a share of. A figure that is not available is written as
 * "not available", never as 0.
 */

type Cell = string | number | null
export const NA = 'not available'
const n = (v: number | null | undefined): Cell => (v === null || v === undefined || !Number.isFinite(v) ? NA : Math.round(v * 10000) / 10000)
const join = (xs: readonly string[]) => xs.join(' + ') || 'none'

export function csvResponse(rows: Cell[][], filename: string): Response {
  // The byte-order mark is for Excel, which otherwise reads Cyrillic as Latin-1. toCsv makes formula-like text inert.
  return new Response(`﻿${toCsv(rows)}`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]+/g, '-')}"`,
      'Cache-Control': 'no-store',
    },
  })
}

// ------------------------------------------------------------ performance
const OUTCOMES = ['enquiries_matched', 'qualified_matched', 'booked_matched', 'attended_matched', 'accepted_matched'] as const
const DELIVERY = ['spend', 'impressions', 'clicks', 'landing_page_views', 'platform_reported_leads'] as const
const outcomeCells = (line: Line): Cell[] => {
  const o = line.outcomes
  return o ? [o.leads, o.qualified, o.booked, o.attended, o.won] : [NA, NA, NA, NA, NA]
}
// Spend is summed from cents in floating point; written as cents, not as 1158.4499999999998.
const deliveryCells = (line: Line): Cell[] => [Math.round(line.delivery.spend * 100) / 100, line.delivery.impressions, line.delivery.clicks, n(line.delivery.landingViews), n(line.delivery.platformLeads)]

export const PERFORMANCE_COLUMNS = {
  campaign: ['client_code', 'currency', 'period_from', 'period_to', 'campaign', 'campaign_external_id', 'platform', 'status', 'origin', 'data_source', ...DELIVERY, ...OUTCOMES, 'delivery_sources'],
  ad: ['client_code', 'currency', 'period_from', 'period_to', 'campaign', 'ad_set', 'ad', 'ad_external_id', 'concept_code', 'publication_status', 'delivery_status', ...DELIVERY, ...OUTCOMES, 'delivery_sources'],
  day: ['client_code', 'currency', 'day', 'campaign', 'campaign_external_id', 'ad', 'ad_external_id', ...DELIVERY, 'reach', 'source'],
  client: [
    'client_code', 'client', 'currency', 'period_from', 'period_to', 'crm', ...DELIVERY,
    'enquiries_all', 'qualified_all', 'booked_all', 'attended_all', 'accepted_all',
    'cost_per_enquiry', 'qualified_share_of_enquiries', 'booked_share_of_enquiries', 'attended_share_of_booked', 'accepted_share_of_attended',
    'latest_delivery_day', 'delivery_sources',
  ],
} as const

export function campaignRows(p: ClientPerformance): Cell[][] {
  const head = [p.client.code, p.client.currency, p.from, p.to]
  return p.campaigns.filter((c) => c.hasData).map((c: CampaignLine) => {
    const extra = c.campaign as CampaignLine['campaign'] & { origin?: string }
    return [...head, c.campaign.name, c.campaign.external_id, c.campaign.platform, c.campaign.status, extra.origin ?? null, c.campaign.data_source, ...deliveryCells(c), ...outcomeCells(c), join(c.sources)]
  })
}

export function adRows(p: ClientPerformance, campaignName: Map<string, string>, conceptCode: Map<string, string>): Cell[][] {
  const head = [p.client.code, p.client.currency, p.from, p.to]
  return p.ads.filter((a) => a.hasData).map((a: AdLine) => [
    ...head, campaignName.get(a.ad.campaign_id) ?? null, a.ad.adset_name, a.ad.name, a.ad.external_id, a.ad.concept_id ? conceptCode.get(a.ad.concept_id) ?? null : null,
    a.ad.publication_status, a.ad.delivery_status, ...deliveryCells(a),
    // An ad without the platform's id cannot be matched to an enquiry, so its outcomes are not available rather than zero.
    ...(a.ad.external_id ? outcomeCells(a) : [NA, NA, NA, NA, NA]), join(a.sources),
  ])
}

export function dayRows(p: ClientPerformance): Cell[][] {
  const campaigns = new Map(p.campaigns.map((c) => [c.campaign.id, c.campaign]))
  const ads = new Map(p.ads.map((a) => [a.ad.id, a.ad]))
  return [...p.rows].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).map((r) => {
    const ad = r.ad_id ? ads.get(r.ad_id) : undefined
    const campaign = campaigns.get(r.campaign_id ?? ad?.campaign_id ?? '')
    return [p.client.code, p.client.currency, r.day, campaign?.name ?? null, campaign?.external_id ?? null, ad?.name ?? null, ad?.external_id ?? null,
      Number(r.spend), Number(r.impressions), Number(r.clicks), n(r.landing_views === null ? null : Number(r.landing_views)), n(r.platform_leads === null ? null : Number(r.platform_leads)),
      n(r.reach === null ? null : Number(r.reach)), r.source]
  })
}

export function clientRow(p: ClientPerformance): Cell[] {
  const o = p.outcomes
  const m = p.metrics
  return [
    p.client.code, p.client.name, p.client.currency, p.from, p.to, p.crm, ...deliveryCells(p),
    ...(o ? [o.leads, o.qualified, o.booked, o.attended, o.won] : [NA, NA, NA, NA, NA]),
    n(m.cpl), n(m.qualification_rate), n(m.booking_rate), n(m.attendance_rate), n(m.acceptance_rate),
    p.latestDay, join(p.sources),
  ]
}

// ---------------------------------------------------------- experiments
export const EXPERIMENT_COLUMNS = [
  'client_code', 'title', 'category', 'design', 'status', 'hypothesis', 'primary_metric', 'decision_rule', 'start_date', 'review_date',
  'evidence_status', 'confidence', 'result', 'decision', 'learning', 'next_action', 'evaluated_at', 'created_at',
] as const

export function experimentRows(experiments: Experiment[], clientCode: Map<string, string>): Cell[][] {
  return experiments.map((e) => [
    clientCode.get(e.client_id) ?? null, e.title, e.category,
    // Observational is never written as a test with a control: the platform chose who saw which ad.
    e.design === 'controlled' ? 'controlled' : 'observational (not an A/B test)',
    e.status, e.hypothesis, e.primary_metric, e.decision_rule, e.start_date, e.review_date,
    e.evidence_status, e.confidence, e.result, e.decision, e.learning, e.next_action, e.evaluated_at, e.created_at,
  ])
}

// -------------------------------------------------------------- research
export const RESEARCH_COLUMNS = [
  'saved_at', 'kind', 'advertiser', 'country', 'treatment_code', 'platform', 'source_url', 'library_id', 'first_seen', 'last_seen', 'active',
  'headline', 'primary_text', 'cta', 'offer', 'format', 'angle_note', 'notes', 'status', 'data_source', 'limitations',
] as const

export function researchRows(records: Research[], treatmentCode: Map<string, string>): Cell[][] {
  return records.map((r) => [
    r.created_at, r.kind, r.advertiser, r.country, r.treatment_id ? treatmentCode.get(r.treatment_id) ?? null : null, r.platform, r.source_url, r.external_ad_id,
    r.first_seen, r.last_seen, r.active === null ? null : r.active ? 'yes' : 'no', r.headline, r.copy, r.cta, r.offer, r.format, r.angle_note, r.notes, r.status, r.source, r.limitations,
  ])
}

// ------------------------------------------------------------- creatives
export const CREATIVE_COLUMNS = [
  'client_code', 'title', 'code', 'kind', 'format', 'status', 'source', 'provider', 'external_job_id', 'external_url', 'concept_code',
  'rights_confirmed', 'rights_note', 'shows_a_patient', 'consent_reference_on_file', 'version', 'tags', 'created_at', 'updated_at',
] as const

export function creativeRows(assets: Asset[], clientCode: Map<string, string>, conceptCode: Map<string, string>): Cell[][] {
  return assets.map((a) => [
    a.client_id ? clientCode.get(a.client_id) ?? null : 'master', a.title, a.code, a.kind, a.format, a.status, a.source, a.provider, a.external_job_id, a.external_url,
    a.concept_id ? conceptCode.get(a.concept_id) ?? null : null, a.rights_confirmed ? 'yes' : 'no', a.rights, a.contains_patient ? 'yes' : 'no',
    // Whether a consent reference is recorded, not the reference itself: that points at a person's paperwork.
    a.contains_patient ? (a.patient_consent_ref?.trim() ? 'yes' : 'no') : null,
    a.version, a.tags.join(', '), a.created_at, a.updated_at,
  ])
}

/** Every export's header, for the test that holds them to "no patient-level field". */
export const ALL_EXPORT_COLUMNS: Record<string, readonly string[]> = {
  'performance:campaign': PERFORMANCE_COLUMNS.campaign, 'performance:ad': PERFORMANCE_COLUMNS.ad, 'performance:day': PERFORMANCE_COLUMNS.day,
  'performance:client': PERFORMANCE_COLUMNS.client, experiments: EXPERIMENT_COLUMNS, research: RESEARCH_COLUMNS, creatives: CREATIVE_COLUMNS,
}
