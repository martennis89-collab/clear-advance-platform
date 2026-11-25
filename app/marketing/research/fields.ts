import { diversity } from '@/lib/marketing/brief'
import { FORMATS, type Research, type Treatment } from '@/lib/marketing/types'

/**
 * What a research record may hold and how a CSV is read into one. Pure: the
 * import preview and the import itself both call `planResearchImport`, so what
 * is shown is exactly what would be saved.
 *
 * Research here is public material a person saved by hand, or a file exported
 * from an official source. Nothing in this module fetches anything.
 */

export const MARKETS = ['Bulgaria', 'United Kingdom', 'United States', 'Spain', 'Germany', 'Australia']
export const PLATFORMS = ['meta', 'google', 'tiktok', 'youtube', 'linkedin', 'website']
export const RESEARCH_KINDS: Record<string, string> = { competitor_ad: 'Competitor ad', website: 'Website', review_insight: 'Review insight', note: 'Note' }
export const RESEARCH_STATUSES = ['unreviewed', 'reviewed', 'used', 'archived'] as const
export const ANALYSIS_FIELDS: [string, string, string][] = [
  ['strategic_idea', 'Strategic idea', 'The underlying reason this might work, in your own words. Not a description of the execution.'],
  ['motivation', 'Motivation it speaks to', ''],
  ['objection', 'Objection it answers', ''],
  ['awareness', 'Awareness level it assumes', ''],
  ['format', 'Format and why it suits the idea', ''],
  ['offer', 'Offer, as far as it can be seen', ''],
  ['relevance', 'Relevance to our clients', 'Which treatment or client this could inform, and what would have to be true for it to apply.'],
]

export const IMPORT_FIELDS = [
  'kind', 'advertiser', 'country', 'treatment', 'platform', 'source_url', 'external_ad_id', 'first_seen', 'last_seen', 'active',
  'copy', 'headline', 'cta', 'offer', 'format', 'landing_url', 'notes',
] as const
export type ImportField = (typeof IMPORT_FIELDS)[number]

// Other names a column for the same thing is commonly given. Matching is on the header with case and punctuation removed.
const ALIASES: Record<ImportField, string[]> = {
  kind: ['type'], advertiser: ['page', 'page_name', 'brand', 'competitor', 'clinic'], country: ['market', 'region'], treatment: ['service'],
  platform: ['network', 'channel'], source_url: ['url', 'link', 'ad_url', 'ad_link', 'source'], external_ad_id: ['ad_id', 'library_id', 'ad_library_id', 'id'],
  first_seen: ['start_date', 'started', 'started_running', 'start'], last_seen: ['end_date', 'ended', 'end'], active: ['is_active', 'status'],
  copy: ['body', 'ad_copy', 'primary_text', 'text'], headline: ['title'], cta: ['call_to_action', 'button'], offer: [], format: ['media_type', 'creative_type'],
  landing_url: ['landing_page', 'destination', 'destination_url', 'website_url'], notes: ['note', 'comment', 'comments'],
}
const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')

export function mapResearchHeader(header: string[]): { mapping: Partial<Record<ImportField, number>>; unmapped: string[] } {
  const mapping: Partial<Record<ImportField, number>> = {}
  const unmapped: string[] = []
  header.forEach((raw, index) => {
    const h = norm(raw)
    const field = IMPORT_FIELDS.find((f) => mapping[f] === undefined && (f === h || ALIASES[f].includes(h)))
    if (field) mapping[field] = index
    else if (raw.trim()) unmapped.push(raw.trim())
  })
  return { mapping, unmapped }
}

export function isoDay(raw: string): string | null {
  const s = raw.trim()
  let parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)?.slice(1, 4)
  if (!parts) {
    const eu = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s)
    if (eu) parts = [eu[3], eu[2].padStart(2, '0'), eu[1].padStart(2, '0')]
  }
  if (!parts) return null
  const iso = parts.join('-')
  const d = new Date(`${iso}T00:00:00Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso
}

export function webAddress(raw: string): string | null {
  try {
    const url = new URL(raw.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

export const platformKey = (raw: string | null | undefined): string | null => raw?.trim().toLowerCase().slice(0, 40) || null

export interface ResearchRow {
  line: number
  kind: string; advertiser: string | null; country: string | null; treatment_id: string | null; platform: string | null
  source_url: string | null; external_ad_id: string | null; first_seen: string | null; last_seen: string | null; active: boolean | null
  copy: string | null; headline: string | null; cta: string | null; offer: string | null; format: string | null; landing_url: string | null; notes: string | null
}
export interface ResearchPlan {
  rows: ResearchRow[]
  errors: { line: number; message: string }[]
  /** Rows repeating a (platform, ad id) seen earlier in the same file. The first one is kept. */
  duplicatesInFile: number
  mapped: ImportField[]
  unmapped: string[]
  total: number
}

const YES = new Set(['yes', 'y', 'true', '1', 'active', 'да'])
const NO = new Set(['no', 'n', 'false', '0', 'inactive', 'ended', 'не'])

/** Read a parsed CSV and say exactly what would be saved. Changes nothing. */
export function planResearchImport(table: string[][], treatments: Pick<Treatment, 'id' | 'code' | 'name'>[]): ResearchPlan {
  const { mapping, unmapped } = mapResearchHeader(table[0] ?? [])
  const mapped = IMPORT_FIELDS.filter((f) => mapping[f] !== undefined)
  const plan: ResearchPlan = { rows: [], errors: [], duplicatesInFile: 0, mapped, unmapped, total: Math.max(table.length - 1, 0) }
  const seen = new Set<string>()

  table.slice(1).forEach((cells, index) => {
    const line = index + 2
    const get = (f: ImportField): string | null => (mapping[f] === undefined ? null : cells[mapping[f]!]?.trim() || null)
    const fail = (message: string) => void plan.errors.push({ line, message })

    const kindRaw = get('kind')
    const kind = kindRaw ? norm(kindRaw) : 'competitor_ad'
    if (!RESEARCH_KINDS[kind]) return fail(`Kind not recognised: "${kindRaw}"`)

    const dates: Record<'first_seen' | 'last_seen', string | null> = { first_seen: null, last_seen: null }
    for (const f of ['first_seen', 'last_seen'] as const) {
      const raw = get(f)
      if (!raw) continue
      dates[f] = isoDay(raw)
      if (!dates[f]) return fail(`Date not understood: "${raw}"`)
    }
    if (dates.first_seen && dates.last_seen && dates.last_seen < dates.first_seen) return fail('Last seen is before first seen')

    const urls: Record<'source_url' | 'landing_url', string | null> = { source_url: null, landing_url: null }
    for (const f of ['source_url', 'landing_url'] as const) {
      const raw = get(f)
      if (!raw) continue
      urls[f] = webAddress(raw)
      if (!urls[f]) return fail(`Not a web address: "${raw.slice(0, 60)}"`)
    }

    const treatmentRaw = get('treatment')
    const treatment = treatmentRaw ? treatments.find((t) => t.code.toLowerCase() === treatmentRaw.toLowerCase() || t.name.toLowerCase() === treatmentRaw.toLowerCase()) : null
    if (treatmentRaw && !treatment) return fail(`Treatment not recognised: "${treatmentRaw}". Use a treatment's code or name.`)

    const activeRaw = get('active')?.toLowerCase()
    const formatRaw = get('format')
    const formatKey = formatRaw ? Object.keys(FORMATS).find((k) => k === norm(formatRaw) || FORMATS[k].label.toLowerCase() === formatRaw.toLowerCase()) : null
    const row: ResearchRow = {
      line, kind, advertiser: get('advertiser'), country: get('country'), treatment_id: treatment?.id ?? null, platform: platformKey(get('platform')),
      ...urls, external_ad_id: get('external_ad_id'), ...dates,
      active: activeRaw ? (YES.has(activeRaw) ? true : NO.has(activeRaw) ? false : null) : null,
      copy: get('copy'), headline: get('headline'), cta: get('cta'), offer: get('offer'), format: formatKey ?? formatRaw, landing_url: urls.landing_url, notes: get('notes'),
    }
    if (!row.advertiser && !row.copy && !row.headline && !row.source_url && !row.notes) return fail('Nothing to save on this row: no advertiser, copy, headline, source link or notes')
    if (row.external_ad_id) {
      const key = `${row.platform ?? ''}|${row.external_ad_id}`
      if (seen.has(key)) return void plan.duplicatesInFile++
      seen.add(key)
    }
    plan.rows.push(row)
  })
  return plan
}

/**
 * Where a proposed concept repeats the advertisement that prompted it. The
 * insight may be borrowed; the wording and the picture may not. Uses the same
 * internal comparison as the diversity check, pointed at the source.
 */
export function copiedFromSource(
  proposed: { idea: string; hook: string; visual: string },
  source: Pick<Research, 'copy' | 'headline' | 'visual_note'>,
): string[] {
  const subject = { label: 'Proposed concept', message: proposed.idea, hook: proposed.hook, visual: proposed.visual }
  const opening = source.copy?.split(/\n|(?<=[.!?])\s/)[0] ?? null
  const { findings } = diversity(subject, [
    { label: 'source', message: source.copy, hook: source.headline, visual: source.visual_note },
    { label: 'source opening', hook: opening },
    // A hook lifted from the body copy, or an idea that restates the headline, is the same copying the other way round.
    { label: 'source crossed', message: source.headline, hook: source.copy },
  ])
  const names: Record<string, string> = { message: 'the idea restates the source’s copy', hook: 'the hook repeats the source’s wording', 'visual approach': 'the visual repeats the source’s visual' }
  return [...new Set(findings.flatMap((f) => f.same))].filter((s) => names[s]).map((s) => names[s])
}
