/**
 * CSV in and out, and the mapping of an exported performance report onto our
 * rows. No dependency: the exports we read (Meta Ads Manager, our own
 * spreadsheets) are plain CSV, and a dependency that parses XLSX would be the
 * largest thing in the bundle for one screen.
 *
 * An import is always previewed first (`planPerformanceImport` changes
 * nothing), reports every row it would not take and why, and is idempotent:
 * the same ad on the same day replaces its figure, it never adds to it.
 */

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const src = text.replace(/^﻿/, '')
  // Semicolon-separated exports are common on Bulgarian-locale spreadsheets.
  const firstLine = src.split(/\r?\n/, 1)[0] ?? ''
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ','
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === sep) { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((x) => x.trim() !== '')) rows.push(row)
      row = []
    } else cell += c
  }
  row.push(cell)
  if (row.some((x) => x.trim() !== '')) rows.push(row)
  return rows
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    let s = v === null || v === undefined ? '' : String(v)
    // A cell a spreadsheet would run as a formula is made inert. A number is a number: -5 stays a figure a spreadsheet can add up.
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
  }
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
}

export const PERFORMANCE_FIELDS = ['day', 'campaign', 'campaign_id', 'adset', 'ad', 'ad_id', 'spend', 'impressions', 'reach', 'clicks', 'landing_views', 'platform_leads'] as const
export type PerformanceField = (typeof PERFORMANCE_FIELDS)[number]

/** Column headers as Ads Manager and our own sheets write them, English and Bulgarian. */
const ALIASES: Record<PerformanceField, RegExp> = {
  day: /^(day|date|reporting starts|ден|дата)$/i,
  campaign: /^(campaign name|campaign|кампания|име на кампанията)$/i,
  campaign_id: /^(campaign id|ид на кампанията)$/i,
  adset: /^(ad set name|adset|ad set|рекламен комплект)$/i,
  ad: /^(ad name|ad|реклама|име на рекламата)$/i,
  ad_id: /^(ad id|ид на рекламата)$/i,
  spend: /^(amount spent.*|spend|cost|похарчена сума.*|разход)$/i,
  impressions: /^(impressions|импресии)$/i,
  reach: /^(reach|обхват)$/i,
  clicks: /^(link clicks|clicks \(all\)|clicks|кликвания.*)$/i,
  landing_views: /^(landing page views|преглеждания на целевата страница)$/i,
  platform_leads: /^(leads|results|website leads|потенциални клиенти|резултати)$/i,
}

export function guessMapping(header: string[]): Partial<Record<PerformanceField, number>> {
  const map: Partial<Record<PerformanceField, number>> = {}
  header.forEach((h, index) => {
    for (const field of PERFORMANCE_FIELDS) {
      if (map[field] === undefined && ALIASES[field].test(h.trim())) { map[field] = index; break }
    }
  })
  return map
}

export interface ParsedPerformanceRow {
  line: number
  day: string
  campaign: string | null; campaignId: string | null; adset: string | null; ad: string | null; adId: string | null
  spend: number; impressions: number; reach: number | null; clicks: number; landingViews: number | null; platformLeads: number | null
}

export interface ImportPlan {
  rows: ParsedPerformanceRow[]
  errors: { line: number; message: string }[]
  /** Rows that repeat an (ad or campaign, day) already seen in this file; the last one wins. */
  duplicates: number
  missing: PerformanceField[]
}

function number(raw: string | undefined): number | null {
  if (raw === undefined) return null
  let s = raw.trim().replace(/[€$£\s ]|лв\.?|BGN|EUR/gi, '')
  if (s === '' || s === '-') return null
  // "1.234,56" and "1,234.56" both occur; with both separators present the last one is the decimal one.
  const comma = s.lastIndexOf(',')
  const dot = s.lastIndexOf('.')
  if (comma >= 0 && dot >= 0) {
    if (comma > dot) s = s.replaceAll('.', '').replace(',', '.')
    else s = s.replaceAll(',', '')
  } else if (comma >= 0 || dot >= 0) {
    // One kind of separator only. Repeated ("1.234.567"), or once before exactly three digits after a short
    // non-zero group ("12.345", "1,234"), it groups thousands: read as a decimal, 12,345 impressions would be 12.
    const sep = comma >= 0 ? ',' : '.'
    const grouping = s.split(sep).length > 2 || /^-?[1-9]\d{0,2}[.,]\d{3}$/.test(s)
    s = grouping ? s.replaceAll(sep, '') : s.replace(',', '.')
  }
  const n = Number(s)
  return Number.isFinite(n) ? n : NaN
}

function day(raw: string | undefined): string | null {
  const s = (raw ?? '').trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (!m) {
    const eu = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s)
    if (eu) m = [s, eu[3], eu[2].padStart(2, '0'), eu[1].padStart(2, '0')] as unknown as RegExpExecArray
  }
  if (!m) return null
  const iso = `${m[1]}-${m[2]}-${m[3]}`
  const d = new Date(`${iso}T00:00:00Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso
}

/** Read a file against a mapping and say exactly what would be imported. Changes nothing. */
export function planPerformanceImport(table: string[][], mapping: Partial<Record<PerformanceField, number>>): ImportPlan {
  const missing = (['day', 'spend', 'impressions'] as PerformanceField[]).filter((f) => mapping[f] === undefined)
  if (mapping.campaign === undefined && mapping.campaign_id === undefined && mapping.ad === undefined && mapping.ad_id === undefined) missing.push('campaign')
  const errors: ImportPlan['errors'] = []
  const seen = new Map<string, ParsedPerformanceRow>()
  let duplicates = 0
  if (missing.length) return { rows: [], errors, duplicates, missing }

  table.slice(1).forEach((cells, index) => {
    const line = index + 2
    const get = (f: PerformanceField) => (mapping[f] === undefined ? undefined : cells[mapping[f]!])
    const text = (f: PerformanceField) => get(f)?.trim() || null
    // A line cut short is not a day of zeros: the figures are missing, not nought.
    const short = (['day', 'spend', 'impressions'] as PerformanceField[]).filter((f) => mapping[f]! >= cells.length)
    if (short.length) return void errors.push({ line, message: `Missing columns: this line has ${cells.length} of the ${table[0].length} columns, so it has no ${short.join(', ').replace('day', 'date')}` })
    const d = day(get('day'))
    if (!d) return void errors.push({ line, message: `Date not understood: "${get('day') ?? ''}"` })
    const spend = number(get('spend')) ?? 0
    const impressions = number(get('impressions')) ?? 0
    const clicks = number(get('clicks')) ?? 0
    const optional = { reach: number(get('reach')), landingViews: number(get('landing_views')), platformLeads: number(get('platform_leads')) }
    const all = [spend, impressions, clicks, ...Object.values(optional).filter((x): x is number => x !== null)]
    if (all.some((x) => Number.isNaN(x))) return void errors.push({ line, message: 'A number could not be read' })
    if (all.some((x) => x < 0)) return void errors.push({ line, message: 'Negative figure' })
    const row: ParsedPerformanceRow = {
      line, day: d, campaign: text('campaign'), campaignId: text('campaign_id'), adset: text('adset'), ad: text('ad'), adId: text('ad_id'),
      spend, impressions: Math.round(impressions), clicks: Math.round(clicks),
      reach: optional.reach === null ? null : Math.round(optional.reach),
      landingViews: optional.landingViews === null ? null : Math.round(optional.landingViews),
      platformLeads: optional.platformLeads === null ? null : Math.round(optional.platformLeads),
    }
    if (!row.campaign && !row.campaignId && !row.ad && !row.adId) return void errors.push({ line, message: 'No campaign or ad on this row' })
    const key = `${row.adId ?? row.ad ?? ''}|${row.campaignId ?? row.campaign ?? ''}|${d}`
    if (seen.has(key)) duplicates++
    seen.set(key, row)
  })
  return { rows: [...seen.values()], errors, duplicates, missing }
}
