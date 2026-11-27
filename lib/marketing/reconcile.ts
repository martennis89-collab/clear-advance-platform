import type { AiProvider } from './ai/provider'
import { buildClientPerformance, loadFunnel } from './funnel'
import { parseCreativeName } from './naming'
import { MarketingError, evaluateExperiment, list, log, must, type Db } from './service'
import type { Ad, Angle, Asset, Campaign, Client, ClientTreatment, Concept, ConceptAngle, EvidenceStatus, Experiment, Hook, Playbook, Treatment } from './types'

/**
 * Historical reconciliation: bringing what a client already ran - campaigns,
 * ads, creatives, tests remembered or kept in a spreadsheet - into the
 * workspace, and saying plainly what is still not known.
 *
 * Two rules run through all of it.
 *
 *   Unknown stays unknown. An imported ad's publication and delivery are
 *   'unknown' until a person confirms them; nothing here defaults a status.
 *
 *   Nothing is classified without a person. A suggestion - from the naming
 *   convention, from words the ad name shares with a concept's title, or from
 *   a model - is shown with the reason it was made and is saved only when a
 *   person ticks the row and saves it. No function here writes a suggestion.
 *
 * The pure functions (suggestions, the missing list, progress) take plain
 * rows so they can be tested on their own; the rest act as the signed-in
 * member of staff, under row level security.
 */

// ------------------------------------------------------------------- shapes
export type AdRow = Pick<Ad, 'id' | 'name' | 'campaign_id' | 'concept_id' | 'angle_id' | 'hook_id' | 'asset_id' | 'external_id' | 'publication_status' | 'delivery_status' | 'first_delivery_on' | 'status_source' | 'status_confirmed_at'>
export type AssetRow = Pick<Asset, 'id' | 'title' | 'code' | 'concept_id' | 'status' | 'kind' | 'source' | 'created_at'>

export interface ConceptOption {
  id: string; code: string; short_code: string; title: string; playbook_id: string; client_id: string | null; requires: string[]
  treatmentId: string; treatmentCode: string
  /** Every angle the concept serves, primary first. */
  angleIds: string[]
}
export interface AngleOption { id: string; code: string; short_code: string; title: string; playbook_id: string; treatmentCode: string }
export interface HookOption { id: string; concept_id: string; short_code: string; text: string }

export interface Index {
  clientCode: string
  concepts: ConceptOption[]
  angles: AngleOption[]
  hooks: HookOption[]
}

export interface Suggestion {
  conceptId: string
  angleId: string | null
  hookId: string | null
  via: 'naming' | 'tokens' | 'ai'
  /** Why it was suggested, in a sentence a person can check. */
  reason: string
  score: number
}

export const PUBLICATION: [Ad['publication_status'], string][] = [
  ['unknown', 'Unknown'], ['not_published', 'Not published'], ['published', 'Published'], ['paused', 'Paused'], ['archived', 'Archived'],
]
export const DELIVERY: [Ad['delivery_status'], string][] = [
  ['unknown', 'Unknown'], ['no_delivery', 'No delivery'], ['delivering', 'Delivering'], ['stopped', 'Stopped'],
]

export const HISTORY_SOURCES: [string, string][] = [
  ['memory', 'Memory of the team or the clinic'], ['spreadsheet', 'A spreadsheet'], ['ads_manager', 'Ads Manager'], ['report', 'A report'],
]

export const statusUnknown = (ad: Pick<Ad, 'publication_status' | 'delivery_status'>): boolean => ad.publication_status === 'unknown' || ad.delivery_status === 'unknown'
export const unclassified = (ad: Pick<Ad, 'concept_id' | 'angle_id' | 'hook_id'>): boolean => !ad.concept_id || !ad.angle_id || !ad.hook_id

// -------------------------------------------------------------- suggestions
/** Words that say nothing about the idea behind an ad. Format tokens and our own name parts are here for the same reason. */
const STOP = new Set([
  'the', 'and', 'for', 'with', 'your', 'you', 'from', 'that', 'this', 'are', 'not', 'our', 'its', 'into', 'out', 'new', 'copy', 'final',
  'ad', 'ads', 'campaign', 'video', 'static', 'image', 'img', 'reel', 'reels', 'story', 'stories', 'feed', 'carousel', 'test', 'draft', 'version',
  'и', 'на', 'за', 'от', 'с', 'в', 'във', 'по', 'да', 'се', 'не', 'реклама', 'видео', 'кампания', 'тест',
])

/** Lower-case words of three or more letters or digits, in any script, without the words above or bare version and format tokens. */
export function tokenize(text: string): string[] {
  return [...new Set(
    text.toLowerCase().split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3 && !STOP.has(w) && !/^v\d+$/.test(w) && !/^\d+$/.test(w) && !/^(static|video)\d+$/.test(w)),
  )]
}

const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')

/** The ad name read by our own naming convention: treatment, angle and concept codes, and the hook when there is one. Null when it does not parse to one concept. */
export function suggestFromNaming(adName: string, index: Index): Suggestion | null {
  const parsed = parseCreativeName(adName)
  if (!parsed?.angle || !parsed.concept) return null
  const angle = index.angles.find((a) => a.treatmentCode === parsed.treatment && a.short_code === parsed.angle)
  if (!angle) return null
  const concept = index.concepts.find((c) => c.treatmentCode === parsed.treatment && c.short_code === parsed.concept && c.angleIds.includes(angle.id))
  if (!concept) return null
  const hook = parsed.hook ? index.hooks.find((h) => h.concept_id === concept.id && h.short_code === parsed.hook) ?? null : null
  const other = parsed.client && parsed.client !== index.clientCode ? ` The name carries client code ${parsed.client}, not ${index.clientCode}.` : ''
  return {
    conceptId: concept.id, angleId: angle.id, hookId: hook?.id ?? null, via: 'naming', score: 1,
    reason: `Name follows the naming convention: ${parsed.treatment} ${parsed.angle} ${parsed.concept}${parsed.hook ? ` ${parsed.hook}${hook ? '' : ' (no such hook)'}` : ''}.${other}`,
  }
}

export interface TokenOptions {
  /** The share of a concept's title words the ad and campaign names must contain. */
  minScore?: number
  /** How far ahead of the next concept the best must be; closer than this is "ambiguous" and nothing is suggested. */
  margin?: number
}

/**
 * Words the ad name (and its campaign's name) share with a concept's title,
 * or the concept's full code appearing in the name. Returns the suggestion,
 * or the reason there is none: nothing scored high enough, or two concepts
 * scored too close to tell apart.
 */
export function suggestFromTokens(adName: string, campaignName: string | null, index: Index, options: TokenOptions = {}): { suggestion: Suggestion | null; why: string } {
  const minScore = options.minScore ?? 0.5
  const margin = options.margin ?? 0.15
  const words = new Set(tokenize(`${adName} ${campaignName ?? ''}`))
  const name = compact(adName)
  const scored = index.concepts.map((c) => {
    if (name.includes(compact(c.code))) return { c, score: 1, shared: [] as string[], code: true }
    const title = tokenize(c.title)
    const shared = title.filter((w) => words.has(w))
    return { c, score: title.length ? shared.length / title.length : 0, shared, code: false }
  }).filter((x) => x.score >= minScore && (x.code || x.shared.length > 0)).sort((a, b) => b.score - a.score)
  if (!scored.length) return { suggestion: null, why: 'No concept title shares enough words with the name.' }
  const [best, next] = scored
  if (next && best.score - next.score < margin) return { suggestion: null, why: `Ambiguous: ${best.c.code} and ${next.c.code} match the name about equally.` }
  return {
    suggestion: {
      conceptId: best.c.id, angleId: best.c.angleIds[0] ?? null, hookId: null, via: 'tokens', score: best.score,
      reason: best.code ? `Name contains the concept code ${best.c.code}.` : `Shares ${best.shared.map((w) => `"${w}"`).join(', ')} with the title "${best.c.title}" (${Math.round(best.score * 100)}% of its words).`,
    },
    why: '',
  }
}

/** The naming convention first, because it is exact; word overlap only when the name is not one of ours. */
export function suggestFor(ad: Pick<AdRow, 'name'>, campaignName: string | null, index: Index, options?: TokenOptions): { suggestion: Suggestion | null; why: string } {
  const named = suggestFromNaming(ad.name, index)
  if (named) return { suggestion: named, why: '' }
  return suggestFromTokens(ad.name, campaignName, index, options)
}

// -------------------------------------------------------- what is missing
export interface MissingItem { key: string; label: string; count: number; href: string }

export interface MissingInput {
  clientCode: string
  hasCrm: boolean
  ads: Pick<AdRow, 'id' | 'concept_id' | 'asset_id' | 'publication_status' | 'delivery_status' | 'first_delivery_on'>[]
  assets: Pick<AssetRow, 'id' | 'concept_id' | 'status'>[]
  experiments: Pick<Experiment, 'concept_id'>[]
  /** Enquiries in the CRM that match no ad or campaign on file; null when it could not be counted. */
  unattributed: number | null
}

/** What is still unknown for a client, each with where to fix it. Only what is actually missing is listed. */
export function missingList(d: MissingInput): MissingItem[] {
  const base = `/marketing/reconcile/${d.clientCode}`
  const tested = new Set(d.experiments.map((e) => e.concept_id).filter(Boolean))
  // A concept has had delivery when one of its ads was seen delivering or has a first day of delivery on file.
  const delivered = new Set(d.ads.filter((a) => a.concept_id && (a.delivery_status === 'delivering' || a.delivery_status === 'stopped' || a.first_delivery_on)).map((a) => a.concept_id))
  const items: MissingItem[] = [
    { key: 'ads_no_concept', label: 'Ads without a concept', count: d.ads.filter((a) => !a.concept_id).length, href: `${base}?view=unclassified#classify` },
    { key: 'ads_no_asset', label: 'Ads without a creative on file', count: d.ads.filter((a) => !a.asset_id).length, href: `${base}?view=no_asset#classify` },
    { key: 'assets_no_concept', label: 'Creatives without a concept', count: d.assets.filter((a) => !a.concept_id && a.status !== 'archived').length, href: `${base}#creatives` },
    { key: 'ads_unknown_status', label: 'Ads whose publication or delivery is unknown', count: d.ads.filter(statusUnknown).length, href: `${base}#status` },
    { key: 'unattributed', label: 'Enquiries not attributed to any ad or campaign', count: d.unattributed ?? 0, href: `/marketing/performance?client=${d.clientCode}&range=90#unattributed` },
    { key: 'delivered_untested', label: 'Concepts that had delivery and have no experiment', count: [...delivered].filter((c) => !tested.has(c)).length, href: `${base}#history` },
    { key: 'no_crm', label: 'No CRM organisation is linked, so outcomes are unknown', count: d.hasCrm ? 0 : 1, href: `/marketing/clients/${d.clientCode}?tab=settings` },
  ]
  return items.filter((i) => i.count > 0)
}

/** Share of the client's ads that are classified (a concept) AND whose status is known. Null with no ads: nothing to measure. */
export function reconcileProgress(ads: Pick<AdRow, 'concept_id' | 'publication_status' | 'delivery_status'>[]): { total: number; classified: number; confirmed: number; done: number; share: number | null } {
  const classified = ads.filter((a) => a.concept_id).length
  const confirmed = ads.filter((a) => !statusUnknown(a)).length
  const done = ads.filter((a) => a.concept_id && !statusUnknown(a)).length
  return { total: ads.length, classified, confirmed, done, share: ads.length ? done / ads.length : null }
}

// --------------------------------------------------------------- AI, opt-in
export interface AiSuggestion { adId: string; conceptCode: string; reason: string }

const AI_SYSTEM = [
  'You help an advertising agency match the names of existing advertisements to creative concepts in its library.',
  'You are given advertisement names, the names of their campaigns, and the list of concept codes with titles. Nothing else is known about the ads.',
  'For each advertisement, give the one concept code that its name clearly refers to, with a one-line reason that quotes the words in the name that support it.',
  'If no concept clearly fits, leave the advertisement out. Never guess, never invent a code, and use only codes from the list.',
  'Answer as JSON: {"suggestions":[{"ref":"a1","concept":"CODE","reason":"..."}]}.',
].join('\n')

/** What is sent: names and codes only. No figures, no statuses, no patient data (none exists in these tables). */
export function aiRequestBody(ads: { ref: string; name: string; campaign: string | null }[], concepts: Pick<ConceptOption, 'code' | 'title'>[]): string {
  return JSON.stringify({ ads: ads.map((a) => ({ ref: a.ref, name: a.name, campaign: a.campaign ?? '' })), concepts: concepts.map((c) => ({ code: c.code, title: c.title })) })
}

/** A model's answer, kept only where it names an ad we sent and a code we have. Everything else is dropped, not repaired. */
export function parseAiSuggestions(text: string, refs: Map<string, string>, codes: Set<string>): AiSuggestion[] {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return []
  }
  const items = Array.isArray((parsed as { suggestions?: unknown })?.suggestions) ? (parsed as { suggestions: unknown[] }).suggestions : []
  const out: AiSuggestion[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const { ref, concept, reason } = item as Record<string, unknown>
    const adId = typeof ref === 'string' ? refs.get(ref) : undefined
    if (!adId || seen.has(adId) || typeof concept !== 'string' || !codes.has(concept)) continue
    seen.add(adId)
    out.push({ adId, conceptCode: concept, reason: (typeof reason === 'string' ? reason : '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'No reason given.' })
  }
  return out
}

export const AI_BATCH = 40

/**
 * Ask the configured model for suggestions. Its use is recorded in
 * mkt_ai_usage whether it succeeds or not. What comes back is a list of
 * suggestions for a person to confirm; nothing is written to an ad.
 */
export async function suggestWithAi(db: Db, provider: AiProvider, ads: { id: string; name: string; campaign: string | null }[], concepts: Pick<ConceptOption, 'code' | 'title'>[]): Promise<AiSuggestion[]> {
  const batch = ads.slice(0, AI_BATCH)
  if (!batch.length || !concepts.length) return []
  const refs = new Map(batch.map((a, i) => [`a${i + 1}`, a.id]))
  const usage = { purpose: 'reconcile_classify', provider: provider.name, model: provider.model, prompt_code: null, prompt_version: null }
  try {
    const result = await provider.complete({
      system: AI_SYSTEM,
      messages: [{ role: 'user', content: aiRequestBody(batch.map((a, i) => ({ ref: `a${i + 1}`, name: a.name, campaign: a.campaign })), concepts) }],
      maxTokens: 4000,
      json: true,
    })
    await recordUsage(db, { ...usage, tokens_in: result.tokensIn, tokens_out: result.tokensOut, ok: true, error_code: null })
    return parseAiSuggestions(result.text, refs, new Set(concepts.map((c) => c.code)))
  } catch (err) {
    const kind = (err as { kind?: string })?.kind ?? 'unknown'
    await recordUsage(db, { ...usage, tokens_in: 0, tokens_out: 0, ok: false, error_code: kind })
    throw new MarketingError(`The AI suggestion failed (${kind.replaceAll('_', ' ')}). Rule-based suggestions are still available.`)
  }
}

async function recordUsage(db: Db, row: Record<string, unknown>): Promise<void> {
  const { error } = await db.from('mkt_ai_usage').insert(row)
  if (error) console.error('[marketing] ai usage not recorded', error.code)
}

/** Suggestions travel back to the page in the URL, so that nothing about them is stored. Short ad id prefixes keep it short. */
export function encodeAiSuggestions(items: AiSuggestion[]): string {
  return Buffer.from(JSON.stringify(items.map((s) => [s.adId.slice(0, 12), s.conceptCode, s.reason.slice(0, 120)])), 'utf8').toString('base64url')
}

export function decodeAiSuggestions(raw: string | undefined, adIds: string[]): AiSuggestion[] {
  if (!raw || raw.length > 12_000) return []
  try {
    const rows = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown
    if (!Array.isArray(rows)) return []
    return rows.flatMap((r) => {
      if (!Array.isArray(r) || typeof r[0] !== 'string' || typeof r[1] !== 'string') return []
      const adId = adIds.find((id) => id.startsWith(r[0]))
      return adId ? [{ adId, conceptCode: r[1], reason: typeof r[2] === 'string' ? r[2].slice(0, 120) : '' }] : []
    })
  } catch {
    return []
  }
}

// ------------------------------------------------------------------ loading
export interface Reconciliation {
  client: Client
  cts: ClientTreatment[]
  treatments: Treatment[]
  index: Index
  ads: AdRow[]
  campaigns: Pick<Campaign, 'id' | 'name' | 'data_source' | 'external_id'>[]
  assets: AssetRow[]
  experiments: Pick<Experiment, 'id' | 'title' | 'concept_id' | 'status' | 'evidence_status' | 'evaluated_at' | 'evaluation'>[]
  imports: { id: string; kind: string; filename: string | null; status: string; rows_ok: number; rows_error: number; created_at: string }[]
  syncs: { id: string; provider: string; mode: string; status: string; started_at: string }[]
  unattributed: number | null
  missing: MissingItem[]
  progress: ReturnType<typeof reconcileProgress>
}

/** The concepts, angles and hooks this client may be classified against: its treatments' playbooks, master and its own, not archived. */
export async function loadIndex(db: Db, client: Pick<Client, 'id' | 'code'>, cts: ClientTreatment[], treatments: Treatment[]): Promise<Index> {
  const playbookIds = cts.map((c) => c.playbook_id).filter((x): x is string => Boolean(x))
  if (!playbookIds.length) return { clientCode: client.code, concepts: [], angles: [], hooks: [] }
  const playbooks = await list<Pick<Playbook, 'id' | 'treatment_id'>>(db.from('mkt_playbooks').select('id, treatment_id').in('id', playbookIds), 'playbooks')
  const codeOf = (playbookId: string) => treatments.find((t) => t.id === playbooks.find((p) => p.id === playbookId)?.treatment_id)
  const [angles, concepts] = await Promise.all([
    list<Angle>(db.from('mkt_angles').select('*').in('playbook_id', playbookIds).eq('archived', false).order('priority'), 'angles'),
    list<Concept>(db.from('mkt_concepts').select('*').in('playbook_id', playbookIds).eq('archived', false).order('code'), 'concepts'),
  ])
  const mine = concepts.filter((c) => !c.client_id || c.client_id === client.id)
  const ids = mine.map((c) => c.id)
  const [links, hooks] = ids.length
    ? await Promise.all([
        list<ConceptAngle>(db.from('mkt_concept_angles').select('*').in('concept_id', ids), 'links'),
        list<Hook>(db.from('mkt_hooks').select('id, concept_id, short_code, text').in('concept_id', ids).eq('archived', false).order('short_code'), 'hooks'),
      ])
    : [[], []]
  return {
    clientCode: client.code,
    angles: angles.map((a) => ({ id: a.id, code: a.code, short_code: a.short_code, title: a.title, playbook_id: a.playbook_id, treatmentCode: codeOf(a.playbook_id)?.code ?? '' })),
    concepts: mine.map((c) => ({
      id: c.id, code: c.code, short_code: c.short_code, title: c.title, playbook_id: c.playbook_id, client_id: c.client_id, requires: c.requires,
      treatmentId: codeOf(c.playbook_id)?.id ?? '', treatmentCode: codeOf(c.playbook_id)?.code ?? '',
      angleIds: links.filter((l) => l.concept_id === c.id).sort((a, b) => Number(b.is_primary) - Number(a.is_primary)).map((l) => l.angle_id),
    })),
    hooks: hooks.map((h) => ({ id: h.id, concept_id: h.concept_id, short_code: h.short_code, text: h.text })),
  }
}

/** The client and the library it is classified against, for an action that writes. */
export async function clientIndex(db: Db, code: string): Promise<{ client: Client; index: Index }> {
  const client = (await must(db.from('mkt_clients').select('*').eq('code', code.toUpperCase()).maybeSingle(), 'client')) as Client | null
  if (!client) throw new MarketingError('That client does not exist.')
  const [cts, treatments] = await Promise.all([
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', client.id), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
  ])
  return { client, index: await loadIndex(db, client, cts.filter((c) => c.status !== 'archived'), treatments) }
}

export async function loadReconciliation(db: Db, client: Client, today = new Date().toISOString().slice(0, 10)): Promise<Reconciliation> {
  const [cts, treatments, ads, campaigns, assets, experiments, imports, syncs] = await Promise.all([
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', client.id).order('priority'), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
    list<AdRow>(db.from('mkt_ads').select('id, name, campaign_id, concept_id, angle_id, hook_id, asset_id, external_id, publication_status, delivery_status, first_delivery_on, status_source, status_confirmed_at').eq('client_id', client.id).order('name').limit(2000), 'ads'),
    list<Pick<Campaign, 'id' | 'name' | 'data_source' | 'external_id'>>(db.from('mkt_campaigns').select('id, name, data_source, external_id').eq('client_id', client.id).order('name'), 'campaigns'),
    list<AssetRow>(db.from('mkt_assets').select('id, title, code, concept_id, status, kind, source, created_at').eq('client_id', client.id).in('status', ['draft', 'in_review', 'revision_requested', 'approved', 'ready']).order('created_at', { ascending: false }).limit(1000), 'assets'),
    list<Reconciliation['experiments'][number]>(db.from('mkt_experiments').select('id, title, concept_id, status, evidence_status, evaluated_at, evaluation').eq('client_id', client.id).order('created_at', { ascending: false }), 'experiments'),
    list<Reconciliation['imports'][number]>(db.from('mkt_imports').select('id, kind, filename, status, rows_ok, rows_error, created_at').eq('client_id', client.id).order('created_at', { ascending: false }).limit(20), 'imports'),
    list<Reconciliation['syncs'][number]>(db.from('mkt_sync_runs').select('id, provider, mode, status, started_at').eq('client_id', client.id).order('started_at', { ascending: false }).limit(10), 'sync runs'),
  ])
  const live = cts.filter((ct) => ct.status !== 'archived')
  const index = await loadIndex(db, client, live, treatments)

  // Unattributed enquiries over the last year: counted from the CRM through the count-only function, matched by exact identifier and nothing else.
  let unattributed: number | null = null
  if (client.organization_id) {
    const from = new Date(Date.parse(`${today}T00:00:00Z`) - 364 * 86_400_000).toISOString().slice(0, 10)
    const funnel = await loadFunnel(db, client.organization_id, from, today)
    if (funnel) {
      const p = buildClientPerformance({ client, from, to: today, performance: [], campaigns: campaigns as Campaign[], ads: ads as Ad[], funnel, crm: 'linked' })
      unattributed = p.unattributed?.total.leads ?? null
    }
  }
  const missing = missingList({ clientCode: client.code, hasCrm: Boolean(client.organization_id), ads, assets, experiments, unattributed })
  return { client, cts: live, treatments, index, ads, campaigns, assets, experiments, imports, syncs, unattributed, missing, progress: reconcileProgress(ads) }
}

export interface ReconcileSummary {
  clientId: string
  ads: number
  unclassified: number
  unknownStatus: number
  noAsset: number
  assetsNoConcept: number
  noCrm: boolean
  share: number | null
}

/** Counts per client for the hub and the Command Centre: what is still unknown, without loading anything per client. */
export async function reconcileSummaries(db: Db, clients: Pick<Client, 'id' | 'organization_id'>[]): Promise<Map<string, ReconcileSummary>> {
  const ids = clients.map((c) => c.id)
  if (!ids.length) return new Map()
  const [ads, assets] = await Promise.all([
    list<Pick<Ad, 'client_id' | 'concept_id' | 'asset_id' | 'publication_status' | 'delivery_status'>>(db.from('mkt_ads').select('client_id, concept_id, asset_id, publication_status, delivery_status').in('client_id', ids).limit(20000), 'ads'),
    list<Pick<Asset, 'client_id' | 'concept_id' | 'status'>>(db.from('mkt_assets').select('client_id, concept_id, status').in('client_id', ids).in('status', ['draft', 'in_review', 'revision_requested', 'approved', 'ready']).limit(20000), 'assets'),
  ])
  return new Map(clients.map((c) => {
    const mine = ads.filter((a) => a.client_id === c.id)
    return [c.id, {
      clientId: c.id, ads: mine.length,
      unclassified: mine.filter((a) => !a.concept_id).length,
      unknownStatus: mine.filter(statusUnknown).length,
      noAsset: mine.filter((a) => !a.asset_id).length,
      assetsNoConcept: assets.filter((a) => a.client_id === c.id && !a.concept_id).length,
      noCrm: !c.organization_id,
      share: reconcileProgress(mine).share,
    }]
  }))
}

// ------------------------------------------------------------------ writing
export interface AdChange {
  adId: string
  /** Undefined leaves the column as it is. */
  conceptId?: string
  angleId?: string
  hookId?: string
  assetId?: string
  /** Checks the concept belongs to this treatment's playbook; nothing is stored for it on the ad. */
  treatmentId?: string
  publication?: Ad['publication_status']
  delivery?: Ad['delivery_status']
  /** The person has checked the status as it now reads. */
  verified?: boolean
}

/**
 * Write the classification and status a person chose for the ads they ticked,
 * and only those. Each ad is checked against this client's own library and
 * logged on its own. A status a person sets or verifies is stamped with who and
 * when, as on the campaign page; "unknown" can be kept, but not verified.
 */
export async function saveAdChanges(db: Db, client: Pick<Client, 'id' | 'code'>, index: Index, changes: AdChange[], userId: string): Promise<number> {
  if (!changes.length) throw new MarketingError('Tick the rows to save first. Nothing is saved for a row that is not ticked.')
  const ids = [...new Set(changes.map((c) => c.adId))]
  const ads = await list<AdRow>(db.from('mkt_ads').select('id, name, campaign_id, concept_id, angle_id, hook_id, asset_id, external_id, publication_status, delivery_status, first_delivery_on, status_source, status_confirmed_at').eq('client_id', client.id).in('id', ids), 'ads')
  const assets = changes.some((c) => c.assetId) ? await list<Pick<Asset, 'id' | 'client_id'>>(db.from('mkt_assets').select('id, client_id').in('id', changes.map((c) => c.assetId).filter((x): x is string => Boolean(x))), 'assets') : []
  let saved = 0
  for (const change of changes) {
    const ad = ads.find((a) => a.id === change.adId)
    if (!ad) throw new MarketingError('One of the ticked ads is not this client\'s.')
    // A row's selects start at what the ad already has; choosing the same again is not a change.
    if (change.conceptId === ad.concept_id) change.conceptId = undefined
    if (change.angleId === ad.angle_id) change.angleId = undefined
    if (change.hookId === ad.hook_id) change.hookId = undefined
    if (change.assetId === ad.asset_id) change.assetId = undefined
    const patch: Record<string, unknown> = {}
    const conceptId = change.conceptId ?? ad.concept_id
    const concept = conceptId ? index.concepts.find((c) => c.id === conceptId) : undefined
    if (change.conceptId) {
      if (!concept) throw new MarketingError(`${ad.name}: that concept is not in this client's playbooks.`)
      patch.concept_id = concept.id
    }
    if (change.treatmentId && concept && concept.treatmentId !== change.treatmentId) throw new MarketingError(`${ad.name}: ${concept.code} is not a concept of the treatment chosen for it.`)
    if (change.angleId) {
      if (!index.angles.some((a) => a.id === change.angleId)) throw new MarketingError(`${ad.name}: that angle is not in this client's playbooks.`)
      if (concept && !concept.angleIds.includes(change.angleId)) throw new MarketingError(`${ad.name}: ${concept.code} does not serve that angle.`)
      patch.angle_id = change.angleId
    } else if (change.conceptId && concept && (!ad.angle_id || !concept.angleIds.includes(ad.angle_id))) {
      // A concept chosen without an angle takes its home angle: that is what the concept is, not a guess.
      patch.angle_id = concept.angleIds[0] ?? null
    }
    if (change.hookId) {
      const hook = index.hooks.find((h) => h.id === change.hookId)
      if (!hook || !concept || hook.concept_id !== concept.id) throw new MarketingError(`${ad.name}: that hook belongs to another concept.`)
      patch.hook_id = hook.id
    } else if (change.conceptId && ad.hook_id && !index.hooks.some((h) => h.id === ad.hook_id && h.concept_id === change.conceptId)) {
      patch.hook_id = null
    }
    if (change.assetId) {
      const asset = assets.find((a) => a.id === change.assetId)
      if (!asset || (asset.client_id && asset.client_id !== client.id)) throw new MarketingError(`${ad.name}: that creative belongs to another client.`)
      patch.asset_id = asset.id
    }
    const publication = change.publication ?? ad.publication_status
    const delivery = change.delivery ?? ad.delivery_status
    if (change.publication && !PUBLICATION.some(([k]) => k === change.publication)) throw new MarketingError('Unknown publication status.')
    if (change.delivery && !DELIVERY.some(([k]) => k === change.delivery)) throw new MarketingError('Unknown delivery status.')
    const statusChanged = publication !== ad.publication_status || delivery !== ad.delivery_status
    if (statusChanged || change.verified) {
      if (delivery === 'delivering' && publication !== 'published') throw new MarketingError(`${ad.name}: an ad that is delivering is published. Set its publication status to Published as well.`)
      if (change.verified && statusUnknown({ publication_status: publication, delivery_status: delivery })) {
        throw new MarketingError(`${ad.name}: choose its publication and delivery status before marking it verified. Unknown stays unknown until someone knows.`)
      }
      Object.assign(patch, { publication_status: publication, delivery_status: delivery, status_source: 'manual', status_confirmed_by: userId, status_confirmed_at: new Date().toISOString() })
    }
    if (!Object.keys(patch).length) continue
    const written = await must<unknown[]>(db.from('mkt_ads').update(patch).eq('id', ad.id).select('id'), 'ad')
    // Row level security answers an update it does not allow with no rows, not an error.
    if (!written?.length) throw new MarketingError('You do not have permission to do that.')
    await log(db, 'ad.reconciled', { type: 'ad', id: ad.id, clientId: client.id }, {
      concept: patch.concept_id ? concept?.code : undefined, angle: patch.angle_id ? index.angles.find((a) => a.id === patch.angle_id)?.code : undefined,
      hook: patch.hook_id ? index.hooks.find((h) => h.id === patch.hook_id)?.short_code : undefined, asset: patch.asset_id ? true : undefined,
      publication: statusChanged || change.verified ? publication : undefined, delivery: statusChanged || change.verified ? delivery : undefined, verified: change.verified || undefined,
    })
    saved++
  }
  return saved
}

/**
 * Give creatives that have no concept the concept a person chose. The angle
 * is the concept's home angle and the treatment its playbook's. An approved
 * creative whose concept changes is no longer what was approved: the database
 * returns it to draft (migration 0039), and the page says so before saving.
 */
export async function saveAssetConcepts(db: Db, client: Pick<Client, 'id'>, index: Index, changes: { assetId: string; conceptId: string; hookId?: string }[]): Promise<number> {
  if (!changes.length) throw new MarketingError('Tick the creatives to save first.')
  const assets = await list<Pick<Asset, 'id' | 'title' | 'client_id'>>(db.from('mkt_assets').select('id, title, client_id').eq('client_id', client.id).in('id', changes.map((c) => c.assetId)), 'assets')
  let saved = 0
  for (const change of changes) {
    const asset = assets.find((a) => a.id === change.assetId)
    if (!asset) throw new MarketingError('One of the ticked creatives is not this client\'s.')
    const concept = index.concepts.find((c) => c.id === change.conceptId)
    if (!concept) throw new MarketingError(`${asset.title}: that concept is not in this client's playbooks.`)
    const hook = change.hookId ? index.hooks.find((h) => h.id === change.hookId && h.concept_id === concept.id) : undefined
    if (change.hookId && !hook) throw new MarketingError(`${asset.title}: that hook belongs to another concept.`)
    const written = await must<unknown[]>(db.from('mkt_assets').update({ concept_id: concept.id, angle_id: concept.angleIds[0] ?? null, hook_id: hook?.id ?? null, treatment_id: concept.treatmentId || null }).eq('id', asset.id).select('id'), 'asset')
    if (!written?.length) throw new MarketingError('You do not have permission to do that.')
    await log(db, 'asset.reconciled', { type: 'asset', id: asset.id, clientId: client.id }, { concept: concept.code, hook: hook?.short_code })
    saved++
  }
  return saved
}

export interface HistoricalInput {
  clientId: string
  conceptId: string
  title: string
  from: string | null
  to: string | null
  observed: string
  evidenceStatus: Exclude<EvidenceStatus, 'untested' | 'needs_retesting'>
  confidence: 'low' | 'medium' | 'high'
  source: string
}

/**
 * A test that ran before this workspace existed, recorded as a COMPLETED,
 * observational experiment flagged historical, with where the knowledge came
 * from. It goes through evaluateExperiment like any evaluation. Its evidence
 * is as old as the observation, so the evaluation is dated to the end of what
 * was observed: an old result ages into "needs retesting" as a new one would.
 */
export async function recordHistoricalExperiment(db: Db, input: HistoricalInput, userId: string): Promise<string> {
  if (!input.title.trim()) throw new MarketingError('Give the test a title.')
  if (!input.observed.trim()) throw new MarketingError('Say what was observed. If nothing is known, record nothing: unknown stays unknown.')
  if (!HISTORY_SOURCES.some(([k]) => k === input.source)) throw new MarketingError('Say where this knowledge comes from: memory, a spreadsheet, Ads Manager or a report.')
  if (!['insufficient_data', 'inconclusive', 'promising', 'validated', 'unsuccessful'].includes(input.evidenceStatus)) throw new MarketingError('Choose what the evidence showed.')
  if (input.from && input.to && input.from > input.to) throw new MarketingError('The test cannot end before it starts.')
  if (input.to && input.to > new Date().toISOString().slice(0, 10)) throw new MarketingError('A historical test has ended. Record one that is still running in the Testing lab.')
  const concept = (await must(db.from('mkt_concepts').select('id, playbook_id, client_id, code').eq('id', input.conceptId).maybeSingle(), 'concept')) as Pick<Concept, 'id' | 'playbook_id' | 'client_id' | 'code'> | null
  if (!concept || (concept.client_id && concept.client_id !== input.clientId)) throw new MarketingError('Choose one of this client\'s concepts.')
  const ct = (await must(db.from('mkt_client_treatments').select('*').eq('client_id', input.clientId).eq('playbook_id', concept.playbook_id).maybeSingle(), 'client treatment')) as ClientTreatment | null
  if (!ct) throw new MarketingError('That concept is not in a treatment this client has.')
  const link = (await list<ConceptAngle>(db.from('mkt_concept_angles').select('*').eq('concept_id', concept.id), 'links')).sort((a, b) => Number(b.is_primary) - Number(a.is_primary))[0]
  const source = HISTORY_SOURCES.find(([k]) => k === input.source)![1]
  const row = (await must(db.from('mkt_experiments').insert({
    client_id: input.clientId, client_treatment_id: ct.id, concept_id: concept.id, angle_id: link?.angle_id ?? null,
    title: input.title.trim().slice(0, 200), category: 'concept', design: 'observational', status: 'draft',
    start_date: input.from, review_date: input.to, playbook_version: ct.playbook_version, owner_id: userId,
    hypothesis: 'Recorded afterwards: no hypothesis was written down before this ran.',
    confounders: `Historical: recorded from ${source.toLowerCase()} after the fact. Not a controlled test; what was delivered was chosen by the platform.`,
  }).select('id').single(), 'experiment')) as { id: string }
  await evaluateExperiment(db, row.id, {
    result: input.observed.trim(), evidenceStatus: input.evidenceStatus, confidence: input.confidence,
    decision: '', learning: '', nextAction: '',
    figures: { historical: true, source: input.source, observed_from: input.from, observed_to: input.to },
  }, userId)
  if (input.to) await must(db.from('mkt_experiments').update({ evaluated_at: `${input.to}T12:00:00.000Z` }).eq('id', row.id).select('id'), 'experiment date')
  await log(db, 'experiment.historical_recorded', { type: 'experiment', id: row.id, clientId: input.clientId }, { concept: concept.code, source: input.source, evidence_status: input.evidenceStatus })
  return row.id
}
