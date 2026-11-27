import { parseCreativeName } from '../naming'
import { list, log, must, type Db } from '../service'
import type { Angle, ClientTreatment, Concept, ConceptAngle, Hook, Treatment } from '../types'
import { publicationStatusFor, type AdsProvider, type MetaAdSet, type MetaInsight, type PublicationStatus } from './meta'
import { IntegrationError, addDays, explainError, normaliseError, windows } from './types'

/**
 * Bring one client's Meta campaigns, ad sets, ads and daily figures into the
 * Marketing OS. Reads from Meta, writes to our own tables, sends nothing back.
 *
 * What it is careful about:
 *
 *   A campaign a person planned here is theirs. When Meta has a campaign with
 *   the same id, or - where we have no id yet - exactly the same name, the plan
 *   gets the id and Meta's status word (external_status) and keeps every other
 *   field it had, its workflow status included. A campaign the sync creates is
 *   recorded as externally originated (origin 'external', data_source 'sync')
 *   and is never approved by anyone: it was running before anyone here saw it.
 *
 *   An ad is linked to a concept only through the naming convention. A name
 *   that does not parse is left unclassified for a person to reconcile; nothing
 *   is matched by resemblance.
 *
 *   Switched on is not delivering. Meta's effective status is stored as Meta
 *   said it (external_status) and, translated, sets publication_status.
 *   delivery_status and the first and last delivery days come from impressions
 *   and from nothing else, so an ACTIVE ad with no impressions ends as
 *   "published, no delivery".
 *
 *   A person's confirmation of an ad's status is kept, with its date and who
 *   made it. Whichever is newer - that confirmation or what Meta reported -
 *   decides publication_status, and status_source says which one it was.
 *
 *   Running it twice changes nothing the second time: campaigns and ads are
 *   matched by Meta's id, and a figure is one row per ad per day.
 *
 * Several writes, no transaction (the Supabase client has none). The order is
 * campaigns, ads, figures, statuses, so stopping half-way leaves records that
 * the next run completes; the run row says which it was.
 */

export interface SyncClient { id: string; code?: string; meta_ad_account: string | null }

export interface SyncOptions {
  /** First and last day, inclusive, 'YYYY-MM-DD'. Default: the last `lookbackDays` days up to today. */
  since?: string
  until?: string
  /** The incremental window when `since` is not given. Default 7. */
  lookbackDays?: number
  /** Recorded on the run. A fixture provider is recorded as 'fixture' whatever is asked for. */
  mode?: 'live' | 'fixture'
  /** 'sync' for the incremental window, 'history' for an import of older days. Recorded on the run. */
  kind?: 'sync' | 'history'
  startedBy?: string | null
  today?: string
  /** Removed from any error text before it is stored. */
  secrets?: string[]
}

export interface SyncStats {
  window: { since: string; until: string }
  campaigns_seen: number; campaigns_created: number; campaigns_linked: number
  adsets_seen: number
  ads_seen: number; ads_created: number; ads_linked_to_concept: number; ads_unclassified: number
  figures_written: number; figures_unmatched: number
  status_kept_manual: number; no_delivery: number; delivering: number
  currency: string | null
  usage_pct: number | null
}

export interface SyncResult { runId: string; status: 'ok' | 'failed'; mode: 'live' | 'fixture'; stats: SyncStats | null; error: string | null }

type CampaignRow = { id: string; name: string; platform: string; external_id: string | null; data_source: string; origin?: string | null; status: string; adopted_at?: string | null; external_status?: string | null }
type AdRow = {
  id: string; name: string; campaign_id: string; external_id: string | null; concept_id: string | null; publication_status: string
  delivery_status: string; status_source: string; status_confirmed_at: string | null; first_delivery_on: string | null; last_delivery_on: string | null
  adset_name: string | null; adset_external_id: string | null; external_status: string | null; external_status_at: string | null
}
const AD_COLUMNS = 'id, name, campaign_id, external_id, concept_id, publication_status, delivery_status, status_source, status_confirmed_at, first_delivery_on, last_delivery_on, adset_name, adset_external_id, external_status, external_status_at'

/** An ad with impressions on any of the last this-many days counts as delivering. Our convention, the same as markDelivery's. */
export const RECENT_DELIVERY_DAYS = 3

/**
 * The campaign workflow status for what Meta reports, for a campaign that came
 * from Meta. Migration 0039 allows such a campaign only published, paused or
 * archived; Meta's IN_PROCESS and WITH_ISSUES have no word there, and null
 * means "leave the status as it is" (external_status carries Meta's word).
 */
export function campaignStatusFor(effectiveStatus: string | null): 'published' | 'paused' | 'archived' | null {
  const p = publicationStatusFor(effectiveStatus)
  return p === 'published' ? 'published' : p === 'paused' ? 'paused' : p === 'archived' ? 'archived' : null
}

/**
 * Whether a recorded campaign may move from `from` to `to` without a person,
 * following app.mkt_campaign_workflow in 0039 for an external campaign that
 * nobody has adopted. Anything else is left for a person to decide.
 */
export function externalTransitionAllowed(from: string, to: string): boolean {
  if (from === to) return false
  return to === 'paused' || to === 'archived' || (to === 'published' && from === 'paused')
}

/**
 * Which status an ad's publication_status rests on: a person's confirmation or
 * the platform's last report, whichever is newer. Pure, so a screen can say
 * which it used without re-deriving it differently.
 */
export function adStatusBasis(ad: { status_confirmed_at: string | null; external_status: string | null; external_status_at: string | null }): { basis: 'manual' | 'platform' | 'none'; at: string | null } {
  const manual = ad.status_confirmed_at
  const platform = ad.external_status && ad.external_status_at ? ad.external_status_at : null
  if (manual && (!platform || manual > platform)) return { basis: 'manual', at: manual }
  if (platform) return { basis: 'platform', at: platform }
  return { basis: 'none', at: null }
}

/** Delivery from impressions only: the first and last day with any, and whether the last is recent. */
export function deliveryFrom(days: string[], today: string, previousFirst: string | null): { delivery_status: 'delivering' | 'stopped' | 'no_delivery'; first_delivery_on: string | null; last_delivery_on: string | null } {
  const sorted = [...days].sort()
  if (!sorted.length) return { delivery_status: previousFirst ? 'stopped' : 'no_delivery', first_delivery_on: previousFirst, last_delivery_on: null }
  const first = previousFirst && previousFirst < sorted[0] ? previousFirst : sorted[0]
  const last = sorted.at(-1)!
  const recent = (Date.parse(today) - Date.parse(last)) / 86_400_000 <= RECENT_DELIVERY_DAYS
  return { delivery_status: recent ? 'delivering' : 'stopped', first_delivery_on: first, last_delivery_on: last }
}

const dayOf = (iso: string | null): string | null => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 10) : null)

export async function syncMeta(db: Db, provider: AdsProvider, client: SyncClient, options: SyncOptions = {}): Promise<SyncResult> {
  const today = options.today ?? new Date().toISOString().slice(0, 10)
  const until = options.until ?? today
  const lookback = Math.max(1, Math.min(options.lookbackDays ?? 7, 37))
  const since = options.since ?? addDays(until, -(lookback - 1))
  // A test double is a test double: no caller can have its run recorded as live.
  const mode = provider.mode === 'fixture' ? 'fixture' : (options.mode ?? 'live')
  const kind = options.kind ?? 'sync'

  const run = (await must(db.from('mkt_sync_runs').insert({
    provider: 'meta', client_id: client.id, kind, mode, status: 'running', started_by: options.startedBy ?? null, stats: { window: { since, until } },
  }).select().single(), 'sync run')) as { id: string; started_at: string }

  try {
    if (!client.meta_ad_account) throw new IntegrationError('not_configured', 'This client has no Meta ad account id.')
    const account = client.meta_ad_account
    const stats: SyncStats = {
      window: { since, until }, campaigns_seen: 0, campaigns_created: 0, campaigns_linked: 0, adsets_seen: 0, ads_seen: 0, ads_created: 0,
      ads_linked_to_concept: 0, ads_unclassified: 0, figures_written: 0, figures_unmatched: 0, status_kept_manual: 0, no_delivery: 0, delivering: 0,
      currency: null, usage_pct: null,
    }

    // Everything is read before anything is written, so a failure at Meta leaves our tables as they were.
    const metaCampaigns = await provider.listCampaigns(account)
    const metaAdSets = await provider.listAdSets(account)
    const metaAds = await provider.listAds(account)
    // When Meta reported these statuses. A confirmation a person makes after this moment is newer than them.
    const observedAt = new Date().toISOString()
    const insights: MetaInsight[] = []
    for (const w of windows(since, until, 30)) insights.push(...(await provider.insights(account, { since: w.since, until: w.until, level: 'ad' })))
    stats.campaigns_seen = metaCampaigns.length
    stats.adsets_seen = metaAdSets.length
    stats.ads_seen = metaAds.length
    stats.currency = insights.find((i) => i.currency)?.currency ?? null
    const adSetById = new Map<string, MetaAdSet>(metaAdSets.map((s) => [s.id, s]))

    // ---------------------------------------------------------- campaigns
    const campaigns = (await list<CampaignRow>(db.from('mkt_campaigns').select('*').eq('client_id', client.id), 'campaigns')).filter((c) => c.platform === 'meta')
    const campaignByExternal = new Map<string, CampaignRow>()
    for (const c of campaigns) if (c.external_id) campaignByExternal.set(c.external_id, c)

    for (const m of metaCampaigns) {
      let row = campaignByExternal.get(m.id)
      if (!row) {
        const planned = campaigns.find((c) => !c.external_id && c.name === m.name)
        if (planned) {
          // The plan gets Meta's id and Meta's word for its state, and nothing else: its workflow status is ours.
          await must(db.from('mkt_campaigns').update({ external_id: m.id, external_status: m.effectiveStatus }).eq('id', planned.id).select(), 'campaign id')
          planned.external_id = m.id
          row = planned
          stats.campaigns_linked++
        }
      }
      const status = campaignStatusFor(m.effectiveStatus)
      if (!row) {
        row = (await must(db.from('mkt_campaigns').insert({
          client_id: client.id, name: m.name, platform: 'meta', objective: m.objective ?? 'leads', external_id: m.id,
          // Running at Meta before anyone here saw it: externally originated, recorded by the sync, approved by nobody.
          origin: 'external', data_source: 'sync', external_status: m.effectiveStatus,
          // The status column has no word for IN_PROCESS or WITH_ISSUES; "paused" is the least claim, and external_status says what Meta said.
          status: status ?? 'paused',
          launch_date: dayOf(m.startTime),
        }).select().single(), 'campaign')) as unknown as CampaignRow
        campaigns.push(row)
        stats.campaigns_created++
      } else if (row.origin === 'external' && !row.adopted_at && (row.data_source === 'sync' || row.data_source === 'import')) {
        // Still Meta's: its name and state follow Meta, within the moves the database allows without a person.
        const patch: Record<string, unknown> = { name: m.name, objective: m.objective ?? 'leads', external_status: m.effectiveStatus }
        if (status && externalTransitionAllowed(row.status, status)) patch.status = status
        await must(db.from('mkt_campaigns').update(patch).eq('id', row.id).select(), 'campaign')
      } else if (row.external_status !== m.effectiveStatus) {
        // Ours, or adopted into our workflow: only Meta's word is recorded beside our status.
        await must(db.from('mkt_campaigns').update({ external_status: m.effectiveStatus }).eq('id', row.id).select(), 'campaign status')
      }
      campaignByExternal.set(m.id, row)
    }

    // ---------------------------------------------------------------- ads
    const ads = await list<AdRow>(db.from('mkt_ads').select(AD_COLUMNS).eq('client_id', client.id), 'ads')
    const adByExternal = new Map<string, AdRow>()
    for (const a of ads) if (a.external_id) adByExternal.set(a.external_id, a)
    const match = await conceptMatcher(db, client.id)
    const metaStatus = new Map<string, { publication: PublicationStatus; raw: string | null }>()

    for (const m of metaAds) {
      const campaign = m.campaignId ? campaignByExternal.get(m.campaignId) : undefined
      const adset = m.adsetId ? adSetById.get(m.adsetId) : undefined
      let row = adByExternal.get(m.id)
      if (!row && campaign) {
        const manual = ads.find((a) => !a.external_id && a.name === m.name && a.campaign_id === campaign.id)
        if (manual) {
          await must(db.from('mkt_ads').update({ external_id: m.id }).eq('id', manual.id).select(), 'ad id')
          manual.external_id = m.id
          row = manual
        }
      }
      const publication = publicationStatusFor(m.effectiveStatus)
      const linked = match(m.name)
      if (!row) {
        // An ad whose campaign Meta did not list cannot be placed, and is not placed by guesswork.
        if (!campaign) { stats.ads_unclassified++; continue }
        row = (await must(db.from('mkt_ads').insert({
          client_id: client.id, campaign_id: campaign.id, name: m.name, external_id: m.id,
          adset_name: adset?.name ?? null, adset_external_id: m.adsetId,
          concept_id: linked?.conceptId ?? null, angle_id: linked?.angleId ?? null, hook_id: linked?.hookId ?? null,
          publication_status: publication, delivery_status: 'unknown', status_source: 'sync',
          external_status: m.effectiveStatus, external_status_at: observedAt,
        }).select().single(), 'ad')) as unknown as AdRow
        ads.push(row)
        stats.ads_created++
      } else {
        // The ad set is Meta's structure: refreshed when Meta names one, never blanked because a listing missed it.
        const patch: Record<string, unknown> = {}
        if (m.adsetId && row.adset_external_id !== m.adsetId) patch.adset_external_id = m.adsetId
        if (adset && row.adset_name !== adset.name) patch.adset_name = adset.name
        // Only an empty link is filled. A link a person made, or removed and remade, is never overwritten.
        if (!row.concept_id && linked) Object.assign(patch, { concept_id: linked.conceptId, angle_id: linked.angleId, hook_id: linked.hookId })
        if (Object.keys(patch).length) await must(db.from('mkt_ads').update(patch).eq('id', row.id).select(), 'ad')
        if (!row.concept_id && linked) row.concept_id = linked.conceptId
      }
      adByExternal.set(m.id, row)
      metaStatus.set(row.id, { publication, raw: m.effectiveStatus })
      if (row.concept_id) stats.ads_linked_to_concept++
      else stats.ads_unclassified++
    }

    // ------------------------------------------------------------- figures
    const onFile = await list<{ id: string; ad_id: string | null; day: string }>(db.from('mkt_performance').select('id, ad_id, day').eq('client_id', client.id).gte('day', since).lte('day', until), 'figures')
    const figureAt = new Map(onFile.filter((f) => f.ad_id).map((f) => [`${f.ad_id}:${f.day}`, f.id]))
    for (const i of insights) {
      const ad = i.adId ? adByExternal.get(i.adId) : undefined
      if (!ad) { stats.figures_unmatched++; continue }
      const figures = {
        client_id: client.id, campaign_id: ad.campaign_id, ad_id: ad.id, day: i.day, spend: Math.round(i.spend * 100) / 100, impressions: i.impressions,
        reach: i.reach === null ? null : Math.round(i.reach),
        // Link clicks where Meta reports them; all clicks only when it does not. The column is one number, and link clicks are the ones a landing page can see.
        clicks: Math.round(i.linkClicks ?? i.allClicks ?? 0),
        landing_views: i.landingViews === null ? null : Math.round(i.landingViews),
        platform_leads: i.platformLeads === null ? null : Math.round(i.platformLeads), source: 'sync', import_id: null,
      }
      const key = `${ad.id}:${i.day}`
      const had = figureAt.get(key)
      if (had) await must(db.from('mkt_performance').update(figures).eq('id', had).select(), 'figure')
      else {
        const row = (await must(db.from('mkt_performance').insert(figures).select().single(), 'figure')) as { id: string }
        figureAt.set(key, row.id)
      }
      stats.figures_written++
    }

    // ------------------------------------------------------------ statuses
    // Only for the ads Meta listed: an ad Meta did not mention is not ours to restate.
    const listed = [...metaStatus.keys()]
    const served = listed.length
      ? (await list<{ ad_id: string; day: string; impressions: number }>(db.from('mkt_performance').select('ad_id, day, impressions').in('ad_id', listed), 'delivery')).filter((f) => Number(f.impressions) > 0)
      : []
    const after = listed.length ? await list<AdRow>(db.from('mkt_ads').select(AD_COLUMNS).in('id', listed), 'ads') : []
    for (const ad of after) {
      const meta = metaStatus.get(ad.id)!
      const patch: Record<string, unknown> = {}
      if (ad.external_status !== meta.raw || ad.external_status_at !== observedAt) Object.assign(patch, { external_status: meta.raw, external_status_at: observedAt })
      // A confirmation made after Meta was read is newer than what Meta said, and stands.
      const manualNewer = ad.status_source === 'manual' && ad.status_confirmed_at !== null && ad.status_confirmed_at > observedAt
      if (manualNewer) stats.status_kept_manual++
      else if (ad.publication_status !== meta.publication || ad.status_source !== 'sync') Object.assign(patch, { publication_status: meta.publication, status_source: 'sync' })

      const delivery = deliveryFrom(served.filter((f) => f.ad_id === ad.id).map((f) => f.day), today, ad.first_delivery_on)
      if (delivery.delivery_status !== ad.delivery_status) patch.delivery_status = delivery.delivery_status
      if (delivery.first_delivery_on !== ad.first_delivery_on) patch.first_delivery_on = delivery.first_delivery_on
      if (delivery.last_delivery_on && delivery.last_delivery_on !== ad.last_delivery_on) patch.last_delivery_on = delivery.last_delivery_on
      if (delivery.delivery_status === 'no_delivery') stats.no_delivery++
      if (delivery.delivery_status === 'delivering') stats.delivering++
      if (Object.keys(patch).length) await must(db.from('mkt_ads').update(patch).eq('id', ad.id).select(), 'ad status')
    }

    stats.usage_pct = provider.usagePct()
    await must(db.from('mkt_sync_runs').update({ status: 'ok', stats, finished_at: new Date().toISOString() }).eq('id', run.id).select(), 'sync run')
    await log(db, 'meta.synced', { type: 'sync_run', id: run.id, clientId: client.id }, { mode, kind, campaigns: stats.campaigns_seen, ads: stats.ads_seen, figures: stats.figures_written }, 'sync')
    return { runId: run.id, status: 'ok', mode, stats, error: null }
  } catch (err) {
    const normal = normaliseError(err, options.secrets)
    // The failure is recorded even if recording it is the next thing to fail.
    await db.from('mkt_sync_runs').update({ status: 'failed', error: explainError(normal), stats: { window: { since, until }, error_kind: normal.kind, usage_pct: provider.usagePct() }, finished_at: new Date().toISOString() }).eq('id', run.id)
    await log(db, 'meta.sync_failed', { type: 'sync_run', id: run.id, clientId: client.id }, { mode, kind, error_kind: normal.kind }, 'sync')
    return { runId: run.id, status: 'failed', mode, stats: null, error: explainError(normal) }
  }
}

/**
 * Match an ad's name to a concept through the naming convention, or return
 * null. The same approach as conceptIndex in service.ts, which is private to
 * that file: treatment code, then angle, then a concept of that angle.
 */
async function conceptMatcher(db: Db, clientId: string): Promise<(name: string) => { conceptId: string; angleId: string | null; hookId: string | null } | null> {
  const cts = await list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', clientId), 'client treatments')
  const playbookIds = cts.map((c) => c.playbook_id).filter((x): x is string => Boolean(x))
  if (!playbookIds.length) return () => null
  const treatments = await list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments')
  const angles = await list<Angle>(db.from('mkt_angles').select('*').in('playbook_id', playbookIds), 'angles')
  const concepts = await list<Concept>(db.from('mkt_concepts').select('*').in('playbook_id', playbookIds), 'concepts')
  const ids = concepts.map((c) => c.id)
  const links = ids.length ? await list<ConceptAngle>(db.from('mkt_concept_angles').select('*').in('concept_id', ids), 'links') : []
  const hooks = ids.length ? await list<Hook>(db.from('mkt_hooks').select('*').in('concept_id', ids), 'hooks') : []
  return (name) => {
    const parsed = parseCreativeName(name)
    if (!parsed?.angle || !parsed.concept) return null
    const treatment = treatments.find((t) => t.code === parsed.treatment)
    const ct = cts.find((c) => c.treatment_id === treatment?.id)
    if (!ct) return null
    const angle = angles.find((a) => a.playbook_id === ct.playbook_id && a.short_code === parsed.angle)
    if (!angle) return null
    const concept = concepts.find((c) => c.short_code === parsed.concept && links.some((l) => l.concept_id === c.id && l.angle_id === angle.id) && (!c.client_id || c.client_id === clientId))
    if (!concept) return null
    const hook = parsed.hook ? hooks.find((h) => h.concept_id === concept.id && h.short_code === parsed.hook) : null
    return { conceptId: concept.id, angleId: angle.id, hookId: hook?.id ?? null }
  }
}
