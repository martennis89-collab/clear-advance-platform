import { FORMATS } from './types'

/**
 * The record imports: campaigns, advertisements, creative metadata and
 * competitor research, each read from a CSV or XLSX table.
 *
 * Every planner here is pure. It is given the table, which column is which,
 * and what is already on file, and it says exactly what would be saved and
 * which rows would not be, each with its line and the reason. The preview and
 * the import both call the same planner with the same inputs, so what a person
 * confirmed is what is written.
 *
 * An import adds records; it never changes one that is already on file. A row
 * whose natural key (the platform's id, or a link, or a title for a client) is
 * already known is skipped and said to be. That is what makes running the
 * same file twice harmless, and what lets a rollback remove only what the
 * import itself brought in.
 */

/** What an import's file input accepts. The server reads the bytes, not the name, and refuses anything else with a reason. */
export const ACCEPT = '.csv,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export type RecordKind = 'campaigns' | 'ads' | 'creatives' | 'research'
export type ImportKind = 'performance' | RecordKind
export const RECORD_KINDS: RecordKind[] = ['campaigns', 'ads', 'creatives', 'research']
export const IMPORT_KINDS: ImportKind[] = ['performance', ...RECORD_KINDS]

export interface FieldSpec { key: string; label: string; aliases: string[]; hint?: string }
export interface KindSpec {
  title: string
  lead: string
  /** Whether every row belongs to one client chosen on the form. */
  client: 'required' | 'default' | 'none'
  fields: FieldSpec[]
  required: string
  /** Header and two clearly fictional example rows, for the template. */
  example: (string | number)[][]
}

export type Mapping = Partial<Record<string, number>>
export interface Skip { line: number; message: string; reason: 'invalid' | 'duplicate' | 'on_file' }
export interface Plan<T> {
  rows: T[]
  /** The mapping the plan was made with: the one given, or the one guessed from the header. */
  mapping: Mapping
  skipped: Skip[]
  /** Fields no column is mapped to that the kind cannot do without. Nothing is planned while any is missing. */
  missing: string[]
  mapped: string[]
  unmapped: string[]
  total: number
}

// -------------------------------------------------------------- headers
/** Header text with case, accents of punctuation and spacing removed; Cyrillic is kept as letters. */
export const normHeader = (s: string): string => s.trim().toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '')

/**
 * Which column is which, from the header alone. A column is given to the first
 * field whose name or alias it matches exactly; nothing is matched on a
 * fragment, because "Ad set name" must not become "Ad name". Columns that
 * match nothing are listed, so a person can map them by hand in the preview.
 */
export function guessColumns(fields: FieldSpec[], header: string[]): { mapping: Mapping; unmapped: string[] } {
  const mapping: Mapping = {}
  const unmapped: string[] = []
  const names = fields.map((f) => ({ key: f.key, names: new Set([f.key, normHeader(f.label), ...f.aliases.map(normHeader)]) }))
  header.forEach((raw, index) => {
    const h = normHeader(raw)
    const field = h ? names.find((f) => mapping[f.key] === undefined && f.names.has(h)) : undefined
    if (field) mapping[field.key] = index
    else if (raw.trim()) unmapped.push(raw.trim())
  })
  return { mapping, unmapped }
}

/** A mapping as a form sends it: `map_<field>` holding a column index, '' for "not in this file". Null when the form has none. */
export function mappingFromForm(fields: FieldSpec[], header: string[], get: (name: string) => string | null, prefix = 'map_'): Mapping | null {
  if (!fields.some((f) => get(`${prefix}${f.key}`) !== null)) return null
  const mapping: Mapping = {}
  for (const f of fields) {
    const raw = (get(`${prefix}${f.key}`) ?? '').trim()
    const index = Number(raw)
    if (raw !== '' && Number.isInteger(index) && index >= 0 && index < header.length) mapping[f.key] = index
  }
  return mapping
}

// --------------------------------------------------------------- values
const MAX_TEXT = 2000
const clip = (s: string | null, n = MAX_TEXT) => (s === null ? null : s.slice(0, n))

export function isoDay(raw: string): string | null {
  const s = raw.trim()
  let parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)?.slice(1, 4)
  if (!parts) {
    const eu = /^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:\s.*)?$/.exec(s)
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

/** An amount of money as a person or a spreadsheet writes it: "1 234,50 лв.", "€20.00", "20". NaN when it is not one. */
export function money(raw: string): number | null {
  let s = raw.trim().replace(/[€$£\s ]|лв\.?|BGN|EUR|USD|GBP/gi, '')
  if (!s || s === '-') return null
  const comma = s.lastIndexOf(',')
  const dot = s.lastIndexOf('.')
  if (comma >= 0 && dot >= 0) s = comma > dot ? s.replaceAll('.', '').replace(',', '.') : s.replaceAll(',', '')
  else if (comma >= 0) s = s.split(',').length > 2 ? s.replaceAll(',', '') : s.replace(',', '.')
  const n = Number(s)
  return Number.isFinite(n) ? n : NaN
}

const YES = new Set(['yes', 'y', 'true', '1', 'active', 'on', 'да', 'активна', 'активен', 'активно'])
const NO = new Set(['no', 'n', 'false', '0', 'inactive', 'ended', 'off', 'не', 'неактивна', 'неактивен', 'спряна', 'приключила'])
export const yesNo = (raw: string | null): boolean | null => {
  const s = raw?.trim().toLowerCase()
  return !s ? null : YES.has(s) ? true : NO.has(s) ? false : null
}

export const platformKey = (raw: string | null | undefined): string | null => raw?.trim().toLowerCase().slice(0, 40) || null

/** The platform as mkt_campaigns stores it. Facebook and Instagram are Meta. */
export function adPlatform(raw: string | null): 'meta' | 'google' | 'tiktok' | 'other' | null {
  const s = raw?.trim().toLowerCase()
  if (!s) return null
  if (/meta|facebook|instagram|fb|ig|messenger|audience network/.test(s)) return 'meta'
  if (/google|adwords|youtube|gads/.test(s)) return 'google'
  if (/tiktok|тикток/.test(s)) return 'tiktok'
  return 'other'
}

/**
 * The status the platform reports, reduced to what we do with it. "Active"
 * at Meta means switched on there; it says nothing about whether anything
 * was delivered, and it is never an approval of ours.
 */
export function externalState(raw: string | null): 'active' | 'paused' | 'archived' | 'unknown' {
  const s = raw?.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (!s) return 'unknown'
  if (/^(active|on|enabled|running|live|delivering|активна|активен|активно|включена|включен|изпълнява_се)$/.test(s)) return 'active'
  if (/^(paused|off|inactive|stopped|campaign_paused|adset_paused|на_пауза|спряна|спрян|поставена_на_пауза|изключена|изключен|неактивна)$/.test(s)) return 'paused'
  if (/^(archived|deleted|removed|completed|ended|архивирана|архивиран|изтрита|изтрит|приключила)$/.test(s)) return 'archived'
  return 'unknown'
}

export function formatKey(raw: string | null): string | null {
  if (!raw) return null
  const n = normHeader(raw)
  return Object.keys(FORMATS).find((k) => k === n || normHeader(FORMATS[k].label) === n || FORMATS[k].token.toLowerCase() === n) ?? raw.slice(0, 60)
}

function reader(mapping: Mapping) {
  return (cells: string[]) => (key: string): string | null => (mapping[key] === undefined ? null : cells[mapping[key]!]?.trim() || null)
}

function start(table: string[][], fields: FieldSpec[], mapping: Mapping | undefined): { mapping: Mapping; mapped: string[]; unmapped: string[] } {
  const header = table[0] ?? []
  const guessed = guessColumns(fields, header)
  const m = mapping ?? guessed.mapping
  const used = new Set(Object.values(m))
  return {
    mapping: m,
    mapped: fields.filter((f) => m[f.key] !== undefined).map((f) => f.key),
    unmapped: header.map((h, i) => (used.has(i) ? '' : h.trim())).filter(Boolean),
  }
}

const blank = <T,>(s: { mapping: Mapping; mapped: string[]; unmapped: string[] }, total: number, missing: string[] = []): Plan<T> => ({ rows: [], mapping: s.mapping, skipped: [], missing, mapped: s.mapped, unmapped: s.unmapped, total })

// ------------------------------------------------------------ campaigns
export const CAMPAIGN_FIELDS: FieldSpec[] = [
  { key: 'name', label: 'Campaign name', aliases: ['campaign', 'name', 'кампания', 'име на кампанията', 'име'] },
  { key: 'external_id', label: 'Campaign ID', aliases: ['campaign_id', 'id', 'ид на кампанията', 'id на кампанията', 'идентификатор на кампанията'], hint: 'The platform\'s id. Recommended: enquiries are matched to a campaign by it.' },
  { key: 'platform', label: 'Platform', aliases: ['network', 'channel', 'платформа', 'канал'], hint: 'Meta, Google, TikTok or other. Blank is read as Meta.' },
  { key: 'objective', label: 'Objective', aliases: ['campaign objective', 'цел', 'цел на кампанията'] },
  { key: 'status', label: 'Status', aliases: ['delivery', 'campaign status', 'campaign delivery', 'статус', 'състояние', 'доставяне', 'изпълнение'], hint: 'As the platform reports it, kept word for word.' },
  { key: 'budget', label: 'Budget', aliases: ['campaign budget', 'daily budget', 'бюджет', 'бюджет на кампанията', 'дневен бюджет'] },
  { key: 'budget_type', label: 'Budget type', aliases: ['вид бюджет', 'тип бюджет'], hint: 'Daily, monthly or lifetime. Blank is read as daily; a lifetime budget is not stored.' },
  { key: 'start_date', label: 'Start date', aliases: ['starts', 'start', 'start time', 'reporting starts', 'начална дата', 'начало', 'стартира'] },
]

export interface CampaignRecord {
  line: number
  name: string; externalId: string | null; platform: 'meta' | 'google' | 'tiktok' | 'other'; objective: string
  externalStatus: string | null; state: ReturnType<typeof externalState>
  dailyBudget: number | null; monthlyBudget: number | null; startDate: string | null
}
export interface ExistingCampaign { id: string; name: string; external_id: string | null }

export function planCampaignImport(table: string[][], mapping: Mapping | undefined, existing: ExistingCampaign[]): Plan<CampaignRecord> {
  const s = start(table, CAMPAIGN_FIELDS, mapping)
  const total = Math.max(table.length - 1, 0)
  if (s.mapping.name === undefined) return blank(s, total, ['name'])
  const plan = blank<CampaignRecord>(s, total)
  const read = reader(s.mapping)
  const seen = new Map<string, number>()
  table.slice(1).forEach((cells, index) => {
    const line = index + 2
    const get = read(cells)
    const skip = (message: string, reason: Skip['reason'] = 'invalid') => void plan.skipped.push({ line, message, reason })
    const name = get('name')
    if (!name) return skip('No campaign name')
    const externalId = get('external_id')
    const budgetRaw = get('budget')
    const budget = budgetRaw ? money(budgetRaw) : null
    if (budget !== null && (Number.isNaN(budget) || budget < 0)) return skip(`Budget not understood: "${budgetRaw}"`)
    const type = (get('budget_type') ?? 'daily').toLowerCase()
    const daily = /daily|day|дневен|ден/.test(type)
    const monthly = /month|месеч/.test(type)
    if (budget !== null && !daily && !monthly && !/lifetime|total|общ|за целия/.test(type)) return skip(`Budget type not understood: "${get('budget_type')}". Use daily, monthly or lifetime.`)
    const dateRaw = get('start_date')
    const startDate = dateRaw ? isoDay(dateRaw) : null
    if (dateRaw && !startDate) return skip(`Date not understood: "${dateRaw}"`)
    const key = externalId ? `id:${externalId}` : `name:${name.toLowerCase()}`
    if (seen.has(key)) return skip(`Repeats line ${seen.get(key)} (same ${externalId ? 'campaign id' : 'name'}); the first one is kept`, 'duplicate')
    seen.set(key, line)
    const known = existing.find((c) => (externalId && c.external_id === externalId) || (!externalId && c.name.toLowerCase() === name.toLowerCase()) || (externalId && !c.external_id && c.name.toLowerCase() === name.toLowerCase()))
    if (known) return skip(`Already on file as "${known.name}"; an import does not change a campaign that exists`, 'on_file')
    const externalStatus = clip(get('status'), 60)
    plan.rows.push({
      line, name: name.slice(0, 200), externalId: clip(externalId, 100), platform: adPlatform(get('platform')) ?? 'meta', objective: clip(get('objective'), 60) ?? 'leads',
      externalStatus, state: externalState(externalStatus),
      dailyBudget: budget !== null && daily ? budget : null, monthlyBudget: budget !== null && monthly ? budget : null, startDate,
    })
  })
  return plan
}

// ------------------------------------------------------------------ ads
export const AD_FIELDS: FieldSpec[] = [
  { key: 'campaign', label: 'Campaign name', aliases: ['campaign', 'кампания', 'име на кампанията'] },
  { key: 'campaign_id', label: 'Campaign ID', aliases: ['ид на кампанията', 'id на кампанията'] },
  { key: 'adset', label: 'Ad set name', aliases: ['ad set', 'adset', 'рекламен комплект', 'име на рекламния комплект'] },
  { key: 'adset_id', label: 'Ad set ID', aliases: ['ид на рекламния комплект', 'id на рекламния комплект'] },
  { key: 'ad', label: 'Ad name', aliases: ['ad', 'name', 'реклама', 'име на рекламата'], hint: 'A name that follows the naming convention links the ad to its angle, concept and hook.' },
  { key: 'ad_id', label: 'Ad ID', aliases: ['id', 'ид на рекламата', 'id на рекламата'], hint: 'Recommended: enquiries are matched to an ad by its id and nothing else.' },
  { key: 'status', label: 'Status', aliases: ['delivery', 'ad status', 'ad delivery', 'статус', 'състояние', 'доставяне'], hint: 'As the platform reports it. Delivery is not read from it.' },
]

export interface AdRecord {
  line: number
  campaign: string | null; campaignId: string | null
  /** The campaign on file this ad goes into; null when the import will create it. */
  campaignRef: string | null
  adset: string | null; adsetId: string | null; name: string; externalId: string | null
  externalStatus: string | null
  publication: 'published' | 'paused' | 'archived' | 'unknown'
}
export interface ExistingAd { name: string; external_id: string | null; campaign_id: string }

export function planAdImport(table: string[][], mapping: Mapping | undefined, existing: { campaigns: ExistingCampaign[]; ads: ExistingAd[] }): Plan<AdRecord> & { newCampaigns: number } {
  const s = start(table, AD_FIELDS, mapping)
  const total = Math.max(table.length - 1, 0)
  const missing = [
    ...(s.mapping.ad === undefined && s.mapping.ad_id === undefined ? ['ad'] : []),
    ...(s.mapping.campaign === undefined && s.mapping.campaign_id === undefined ? ['campaign'] : []),
  ]
  if (missing.length) return { ...blank(s, total, missing), newCampaigns: 0 }
  const plan = blank<AdRecord>(s, total)
  const read = reader(s.mapping)
  const seen = new Map<string, number>()
  const creating = new Set<string>()
  table.slice(1).forEach((cells, index) => {
    const line = index + 2
    const get = read(cells)
    const skip = (message: string, reason: Skip['reason'] = 'invalid') => void plan.skipped.push({ line, message, reason })
    const name = get('ad')
    const externalId = get('ad_id')
    if (!name && !externalId) return skip('No ad name or ad id')
    const campaign = get('campaign')
    const campaignId = get('campaign_id')
    if (!campaign && !campaignId) return skip('No campaign name or campaign id')
    const campaignKey = campaignId ? `id:${campaignId}` : `name:${campaign!.toLowerCase()}`
    const key = externalId ? `id:${externalId}` : `${campaignKey}|${name!.toLowerCase()}`
    if (seen.has(key)) return skip(`Repeats line ${seen.get(key)} (same ${externalId ? 'ad id' : 'campaign and ad name'}); the first one is kept`, 'duplicate')
    seen.set(key, line)
    const sameName = (c: ExistingCampaign) => Boolean(campaign) && c.name.toLowerCase() === campaign!.toLowerCase()
    const onFile = existing.campaigns.find((c) => (campaignId && c.external_id === campaignId) || (!campaignId && sameName(c)))
      ?? (campaignId ? existing.campaigns.find((c) => !c.external_id && sameName(c)) : undefined)
    const known = existing.ads.find((a) => (externalId && a.external_id === externalId) || (!externalId && onFile && a.campaign_id === onFile.id && a.name.toLowerCase() === name!.toLowerCase()))
    if (known) return skip(`Already on file as "${known.name}"; an import does not change an ad that exists`, 'on_file')
    if (!onFile) creating.add(campaignKey)
    const externalStatus = clip(get('status'), 60)
    const state = externalState(externalStatus)
    plan.rows.push({
      line, campaign: clip(campaign, 200), campaignId: clip(campaignId, 100), campaignRef: onFile?.id ?? null,
      adset: clip(get('adset'), 200), adsetId: clip(get('adset_id'), 100), name: (name ?? externalId!).slice(0, 200), externalId: clip(externalId, 100),
      externalStatus, publication: state === 'active' ? 'published' : state,
    })
  })
  return { ...plan, newCampaigns: creating.size }
}

// ------------------------------------------------------------ creatives
export const ASSET_KINDS = ['image', 'video', 'logo', 'brand', 'clinician', 'clinic', 'equipment', 'patient', 'document', 'reference', 'export'] as const

export const CREATIVE_FIELDS: FieldSpec[] = [
  { key: 'title', label: 'Title', aliases: ['name', 'creative', 'creative name', 'asset', 'заглавие', 'име', 'криейтив'] },
  { key: 'client_code', label: 'Client code', aliases: ['client', 'клиент', 'код на клиента'], hint: 'The client\'s code (for example SNAP). Blank uses the client chosen above.' },
  { key: 'kind', label: 'Kind', aliases: ['type', 'вид', 'тип'], hint: `One of: ${ASSET_KINDS.join(', ')}. Blank: video for a video format, otherwise image.` },
  { key: 'format', label: 'Format', aliases: ['placement', 'aspect', 'формат'] },
  { key: 'external_url', label: 'External URL', aliases: ['url', 'link', 'file', 'file url', 'drive link', 'линк', 'връзка', 'адрес'] },
  { key: 'note', label: 'Note', aliases: ['notes', 'comment', 'бележка', 'бележки', 'коментар'] },
  { key: 'concept_code', label: 'Concept code', aliases: ['concept', 'концепция', 'код на концепцията'], hint: 'A concept\'s full code, for example INV-A01-C02. Looked up in the client\'s own playbooks only.' },
  { key: 'hook_code', label: 'Hook code', aliases: ['hook', 'кука', 'код на куката'], hint: 'H01, or the concept code and the hook (INV-A01-C02-H01).' },
  { key: 'provider', label: 'Provider', aliases: ['generator', 'tool', 'source', 'доставчик', 'инструмент'], hint: 'For example higgsfield. Recorded as said; nothing is fetched from it.' },
  { key: 'external_job_id', label: 'External job id', aliases: ['job id', 'job', 'generation id', 'provider id', 'ид на задачата'] },
  { key: 'tags', label: 'Tags', aliases: ['labels', 'етикети', 'тагове'], hint: 'Separated by commas or semicolons.' },
  { key: 'rights', label: 'Rights note', aliases: ['rights', 'licence', 'license', 'usage rights', 'права', 'права за ползване'], hint: 'Recorded as a note. Rights are never confirmed by an import.' },
]

export interface CreativeRecord {
  line: number
  clientId: string; title: string; kind: (typeof ASSET_KINDS)[number]; format: string | null; externalUrl: string | null; note: string | null
  conceptId: string | null; angleId: string | null; hookId: string | null; treatmentId: string | null
  provider: string | null; externalJobId: string | null; tags: string[]; rights: string | null
  /** A concept or hook was named in the file and could not be found in the client's playbooks. The creative is imported unlinked. */
  needsClassification: string | null
}
export interface CreativeContext {
  clients: { id: string; code: string }[]
  /** The client chosen on the form, used for rows with no client code. */
  defaultClientId: string | null
  /** For each client, the concepts of the playbooks it uses. */
  concepts: { clientId: string; id: string; code: string; angleId: string | null; treatmentId: string | null; ownerClientId: string | null }[]
  hooks: { conceptId: string; id: string; short_code: string }[]
  existing: { client_id: string | null; title: string; external_url: string | null; provider: string | null; external_job_id: string | null }[]
}

const creativeKey = (r: { clientId: string | null; title: string; externalUrl: string | null; provider: string | null; externalJobId: string | null }) =>
  r.externalUrl ? `url:${r.externalUrl}` : r.externalJobId ? `job:${r.provider ?? ''}|${r.externalJobId}` : `title:${r.clientId}|${r.title.toLowerCase()}`

export function planCreativeImport(table: string[][], mapping: Mapping | undefined, ctx: CreativeContext): Plan<CreativeRecord> & { needsClassification: number } {
  const s = start(table, CREATIVE_FIELDS, mapping)
  const total = Math.max(table.length - 1, 0)
  if (s.mapping.title === undefined) return { ...blank(s, total, ['title']), needsClassification: 0 }
  const plan = blank<CreativeRecord>(s, total)
  const read = reader(s.mapping)
  const seen = new Map<string, number>()
  const onFile = new Set(ctx.existing.map((e) => creativeKey({ clientId: e.client_id, title: e.title, externalUrl: e.external_url, provider: e.provider, externalJobId: e.external_job_id })))
  table.slice(1).forEach((cells, index) => {
    const line = index + 2
    const get = read(cells)
    const skip = (message: string, reason: Skip['reason'] = 'invalid') => void plan.skipped.push({ line, message, reason })
    const title = get('title')
    if (!title) return skip('No title')
    const code = get('client_code')
    const client = code ? ctx.clients.find((c) => c.code.toLowerCase() === code.toLowerCase()) : ctx.clients.find((c) => c.id === ctx.defaultClientId)
    if (code && !client) return skip(`Client code not recognised: "${code}"`)
    if (!client) return skip('No client: give a client code, or choose the client above')
    const urlRaw = get('external_url')
    const externalUrl = urlRaw ? webAddress(urlRaw) : null
    if (urlRaw && !externalUrl) return skip(`Not a web address: "${urlRaw.slice(0, 60)}"`)
    const format = formatKey(get('format'))
    const kindRaw = get('kind')
    const kind = kindRaw ? ASSET_KINDS.find((k) => k === normHeader(kindRaw)) : format && /video|ugc/i.test(format) ? 'video' : 'image'
    if (!kind) return skip(`Kind not recognised: "${kindRaw}". Use one of: ${ASSET_KINDS.join(', ')}`)
    const provider = get('provider')?.toLowerCase().slice(0, 40) ?? null
    const externalJobId = clip(get('external_job_id'), 200)

    let needs: string | null = null
    const conceptRaw = get('concept_code')
    const hookRaw = get('hook_code')
    const own = ctx.concepts.filter((c) => c.clientId === client.id && (!c.ownerClientId || c.ownerClientId === client.id))
    const concept = conceptRaw ? own.find((c) => c.code.toLowerCase() === conceptRaw.toLowerCase()) ?? null : null
    if (conceptRaw && !concept) needs = `Concept "${conceptRaw.slice(0, 40)}" is not in this client's playbooks`
    let hookId: string | null = null
    if (hookRaw) {
      const short = /H\d{2,3}$/i.exec(hookRaw.trim())?.[0]?.toUpperCase()
      const hook = concept && short ? ctx.hooks.find((h) => h.conceptId === concept.id && h.short_code.toUpperCase() === short) : undefined
      if (hook) hookId = hook.id
      else needs ??= concept ? `Hook "${hookRaw.slice(0, 40)}" is not one of ${concept.code}'s hooks` : `Hook "${hookRaw.slice(0, 40)}" was given without a concept that could be found`
    }

    const record: CreativeRecord = {
      line, clientId: client.id, title: title.slice(0, 200), kind, format, externalUrl, note: clip(get('note')),
      conceptId: concept?.id ?? null, angleId: concept?.angleId ?? null, hookId, treatmentId: concept?.treatmentId ?? null,
      provider, externalJobId,
      tags: [...new Set((get('tags') ?? '').split(/[,;|]/).map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 20),
      rights: clip(get('rights'), 1000),
      needsClassification: needs ?? (concept ? null : 'No concept given'),
    }
    const key = creativeKey(record)
    if (seen.has(key)) return skip(`Repeats line ${seen.get(key)} (same ${record.externalUrl ? 'link' : record.externalJobId ? 'provider job' : 'title for this client'}); the first one is kept`, 'duplicate')
    seen.set(key, line)
    if (onFile.has(key)) return skip(`Already on file (same ${record.externalUrl ? 'link' : record.externalJobId ? 'provider job' : 'title for this client'}); an import does not change a creative that exists`, 'on_file')
    plan.rows.push(record)
  })
  return { ...plan, needsClassification: plan.rows.filter((r) => r.needsClassification).length }
}

// ------------------------------------------------------------- research
export const RESEARCH_KINDS: Record<string, string> = { competitor_ad: 'Competitor ad', website: 'Website', review_insight: 'Review insight', note: 'Note' }

/**
 * Headers in English and Bulgarian, including the ones the agency's own "Meta
 * Ad Research" sheet is likely to use. That sheet was not available when this
 * was written, so the list is forgiving rather than exact, and every column
 * can be re-mapped by hand in the preview.
 */
export const RESEARCH_FIELDS: FieldSpec[] = [
  { key: 'kind', label: 'Kind', aliases: ['type', 'record type', 'вид', 'тип'], hint: 'competitor_ad, website, review_insight or note. Blank is a competitor ad.' },
  { key: 'advertiser', label: 'Advertiser', aliases: ['page', 'page name', 'brand', 'competitor', 'clinic', 'advertiser name', 'рекламодател', 'страница', 'име на страницата', 'конкурент', 'клиника', 'марка'] },
  { key: 'country', label: 'Country', aliases: ['market', 'region', 'държава', 'страна', 'пазар', 'регион'] },
  { key: 'treatment', label: 'Treatment', aliases: ['service', 'procedure', 'лечение', 'услуга', 'процедура'], hint: 'A treatment\'s code or name as it is in the playbooks.' },
  { key: 'platform', label: 'Platform', aliases: ['network', 'channel', 'платформа', 'канал'] },
  { key: 'source_url', label: 'Ad link', aliases: ['url', 'link', 'ad url', 'ad link', 'source', 'source url', 'ad library link', 'library link', 'линк', 'линк към рекламата', 'връзка', 'адрес'] },
  { key: 'external_ad_id', label: 'Library id', aliases: ['ad id', 'library id', 'ad library id', 'id', 'library_id', 'ид', 'ид в библиотеката', 'id в библиотеката', 'номер'] },
  { key: 'first_seen', label: 'First seen', aliases: ['start date', 'started', 'started running', 'start', 'first seen date', 'видяна за първи път', 'първо видяна', 'начална дата', 'стартирана'] },
  { key: 'last_seen', label: 'Last seen', aliases: ['end date', 'ended', 'end', 'last seen date', 'видяна за последно', 'последно видяна', 'крайна дата'] },
  { key: 'active', label: 'Active', aliases: ['is active', 'status', 'still running', 'running', 'активна', 'активен', 'статус', 'върви ли'] },
  { key: 'copy', label: 'Primary text', aliases: ['copy', 'body', 'ad copy', 'primary text', 'text', 'ad text', 'текст', 'основен текст', 'текст на рекламата', 'копи'] },
  { key: 'headline', label: 'Headline', aliases: ['title', 'заглавие'] },
  { key: 'hook', label: 'Hook', aliases: ['opening', 'first line', 'кука', 'начало', 'първо изречение'], hint: 'Saved in the notes, marked as from the file.' },
  { key: 'offer', label: 'Offer', aliases: ['promotion', 'promo', 'оферта', 'промоция', 'предложение'] },
  { key: 'angle', label: 'Angle', aliases: ['angle note', 'message', 'ъгъл', 'послание'] },
  { key: 'format', label: 'Format', aliases: ['media type', 'creative type', 'формат', 'вид креатив'] },
  { key: 'cta', label: 'CTA', aliases: ['call to action', 'button', 'бутон', 'призив', 'призив към действие'] },
  { key: 'landing_url', label: 'Landing page', aliases: ['landing page', 'destination', 'destination url', 'website url', 'целева страница', 'сайт'] },
  { key: 'notes', label: 'Notes', aliases: ['note', 'comment', 'comments', 'бележки', 'бележка', 'коментар', 'коментари'] },
]
/** The original research import's field names, kept for the screens that list them. */
export const RESEARCH_IMPORT_FIELDS = RESEARCH_FIELDS.map((f) => f.key)

export interface ResearchRow {
  line: number
  kind: string; advertiser: string | null; country: string | null; treatment_id: string | null; platform: string | null
  source_url: string | null; external_ad_id: string | null; first_seen: string | null; last_seen: string | null; active: boolean | null
  copy: string | null; headline: string | null; cta: string | null; offer: string | null; format: string | null; landing_url: string | null
  angle_note: string | null; notes: string | null
}

/**
 * Competitor research. A record with a library id is the same advertisement
 * as another with the same platform and id; the first in a file is kept and
 * one already on file is not saved again. Records without an id cannot be
 * recognised as repeats and are all saved.
 */
export function planResearchImport(
  table: string[][],
  treatments: { id: string; code: string; name: string }[],
  mapping?: Mapping,
  saved: Set<string> = new Set(),
): Plan<ResearchRow> {
  const s = start(table, RESEARCH_FIELDS, mapping)
  const plan = blank<ResearchRow>(s, Math.max(table.length - 1, 0), s.mapped.length ? [] : ['any recognised column'])
  if (plan.missing.length) return plan
  const read = reader(s.mapping)
  const seen = new Map<string, number>()

  table.slice(1).forEach((cells, index) => {
    const line = index + 2
    const get = read(cells)
    const skip = (message: string, reason: Skip['reason'] = 'invalid') => void plan.skipped.push({ line, message, reason })

    const kindRaw = get('kind')
    const kind = kindRaw ? normHeader(kindRaw) : 'competitor_ad'
    if (!RESEARCH_KINDS[kind]) return skip(`Kind not recognised: "${kindRaw}"`)

    const dates: Record<'first_seen' | 'last_seen', string | null> = { first_seen: null, last_seen: null }
    for (const f of ['first_seen', 'last_seen'] as const) {
      const raw = get(f)
      if (!raw) continue
      dates[f] = isoDay(raw)
      if (!dates[f]) return skip(`Date not understood: "${raw}"`)
    }
    if (dates.first_seen && dates.last_seen && dates.last_seen < dates.first_seen) return skip('Last seen is before first seen')

    const urls: Record<'source_url' | 'landing_url', string | null> = { source_url: null, landing_url: null }
    for (const f of ['source_url', 'landing_url'] as const) {
      const raw = get(f)
      if (!raw) continue
      urls[f] = webAddress(raw)
      if (!urls[f]) return skip(`Not a web address: "${raw.slice(0, 60)}"`)
    }

    const treatmentRaw = get('treatment')
    const treatment = treatmentRaw ? treatments.find((t) => t.code.toLowerCase() === treatmentRaw.toLowerCase() || t.name.toLowerCase() === treatmentRaw.toLowerCase()) : null
    if (treatmentRaw && !treatment) return skip(`Treatment not recognised: "${treatmentRaw}". Use a treatment's code or name.`)

    const hook = get('hook')
    const notes = [get('notes'), hook ? `Hook (from the file): ${hook}` : null].filter(Boolean).join('\n\n') || null
    const row: ResearchRow = {
      line, kind, advertiser: clip(get('advertiser'), 200), country: clip(get('country'), 80), treatment_id: treatment?.id ?? null, platform: platformKey(get('platform')),
      ...urls, external_ad_id: clip(get('external_ad_id'), 100), ...dates,
      active: yesNo(get('active')),
      copy: clip(get('copy'), 6000), headline: clip(get('headline'), 500), cta: clip(get('cta'), 100), offer: clip(get('offer'), 1000), format: formatKey(get('format')),
      angle_note: clip(get('angle'), 1000), notes: clip(notes, 6000),
    }
    if (!row.advertiser && !row.copy && !row.headline && !row.source_url && !row.notes) return skip('Nothing to save on this row: no advertiser, copy, headline, link or notes')
    if (row.external_ad_id) {
      const key = `${row.platform ?? ''}|${row.external_ad_id}`
      if (seen.has(key)) return skip(`Repeats line ${seen.get(key)} (same platform and library id); the first one is kept`, 'duplicate')
      seen.set(key, line)
      if (saved.has(key)) return skip('Already saved (same platform and library id)', 'on_file')
    }
    plan.rows.push(row)
  })
  return plan
}

// ------------------------------------------------------------ the specs
export const PERFORMANCE_TEMPLATE: (string | number)[][] = [
  ['Day', 'Campaign name', 'Campaign ID', 'Ad set name', 'Ad name', 'Ad ID', 'Amount spent (EUR)', 'Impressions', 'Reach', 'Link clicks', 'Landing page views', 'Leads'],
  ['2026-01-05', 'EXAMPLE Leads Sofia (fictional)', 'example_cmp_001', 'EXAMPLE Broad', 'CA_EXMPL_INV_A01_C01_H01_STATIC45_V01', 'example_ad_001', '12.40', 1520, 1180, 21, 14, 2],
  ['2026-01-05', 'EXAMPLE Leads Sofia (fictional)', 'example_cmp_001', 'EXAMPLE Broad', 'EXAMPLE unnamed ad', 'example_ad_002', '6.10', 700, 610, 8, 5, 0],
]

export const SPECS: Record<RecordKind, KindSpec> = {
  campaigns: {
    title: 'Campaign records',
    lead: 'Campaigns as the ad platform lists them. Each becomes an imported, external campaign: live at the platform is recorded as live there, never as approved here.',
    client: 'required', fields: CAMPAIGN_FIELDS, required: 'Campaign name. Campaign ID is strongly recommended.',
    example: [
      CAMPAIGN_FIELDS.map((f) => f.label),
      ['EXAMPLE Leads Sofia (fictional)', 'example_cmp_001', 'Meta', 'Leads', 'ACTIVE', '20.00', 'Daily', '2026-01-05'],
      ['EXAMPLE Awareness Plovdiv (fictional)', 'example_cmp_002', 'Meta', 'Awareness', 'PAUSED', '450', 'Monthly', '05.01.2026'],
    ],
  },
  ads: {
    title: 'Advertisement records',
    lead: 'Ads with their campaign and ad set. Publication is taken from the status in the file; delivery stays unknown until figures arrive.',
    client: 'required', fields: AD_FIELDS, required: 'Ad name or Ad ID, and Campaign name or Campaign ID.',
    example: [
      AD_FIELDS.map((f) => f.label),
      ['EXAMPLE Leads Sofia (fictional)', 'example_cmp_001', 'EXAMPLE Broad', 'example_set_001', 'CA_EXMPL_INV_A01_C01_H01_STATIC45_V01', 'example_ad_001', 'ACTIVE'],
      ['EXAMPLE Leads Sofia (fictional)', 'example_cmp_001', 'EXAMPLE Broad', 'example_set_001', 'EXAMPLE unnamed ad', 'example_ad_002', 'PAUSED'],
    ],
  },
  creatives: {
    title: 'Creative metadata',
    lead: 'Creatives that already exist elsewhere (a drive, a generator such as Higgsfield). Each is recorded as a draft with its rights unconfirmed: an import never approves a creative.',
    client: 'default', fields: CREATIVE_FIELDS, required: 'Title, and a client (a Client code column or the client chosen on the form).',
    example: [
      CREATIVE_FIELDS.map((f) => f.label),
      ['EXAMPLE Meeting smile 4:5 (fictional)', 'EXMPL', 'image', 'static_4x5', 'https://example.com/creatives/meeting-4x5.png', 'Fictional example row', 'INV-A01-C01', 'H01', '', '', 'example, feed', 'Stock licence, see drive (fictional)'],
      ['EXAMPLE Vertical walkthrough (fictional)', 'EXMPL', 'video', 'video_9x16', '', 'Fictional example row', '', '', 'higgsfield', 'example-job-0001', 'example', ''],
    ],
  },
  research: {
    title: 'Competitor research',
    lead: 'Public advertisements a person saved, for example the agency\'s "Meta Ad Research" spreadsheet. Saved as unreviewed research; nothing is fetched from the links.',
    client: 'none', fields: RESEARCH_FIELDS, required: 'Any recognised column. Each row needs an advertiser, copy, headline, link or notes.',
    example: [
      RESEARCH_FIELDS.map((f) => f.label),
      ['competitor_ad', 'EXAMPLE Dental Studio (fictional)', 'Bulgaria', '', 'meta', 'https://example.com/ads/0001', 'example-lib-0001', '2026-01-02', '2026-01-20', 'yes', 'Прав избор за усмивка, без метални брекети. (fictional)', 'Безплатна консултация (fictional)', 'Криете ли усмивката си?', 'Free first consultation', 'Discreet treatment', 'static_4x5', 'Book now', 'https://example.com/landing', 'Fictional example row'],
      ['competitor_ad', 'EXAMPLE Smile Clinic (fictional)', 'Bulgaria', '', 'meta', 'https://example.com/ads/0002', 'example-lib-0002', '05.01.2026', '', 'no', 'Плащане на вноски. (fictional)', 'Месечни вноски (fictional)', '', 'Monthly payments', 'Affordability', 'video_9x16', 'Learn more', '', 'Fictional example row'],
    ],
  },
}

export const KIND_TITLES: Record<ImportKind, string> = {
  performance: 'Performance figures', campaigns: SPECS.campaigns.title, ads: SPECS.ads.title, creatives: SPECS.creatives.title, research: SPECS.research.title,
}

/** The header and example rows of a template, for every kind including performance. */
export function templateRows(kind: ImportKind): (string | number)[][] {
  return kind === 'performance' ? PERFORMANCE_TEMPLATE : SPECS[kind].example
}
