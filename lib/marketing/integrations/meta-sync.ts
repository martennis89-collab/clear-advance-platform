import { parseCreativeName } from '../naming'
import { list, log, markDelivery, must, type Db } from '../service'
import type { Angle, ClientTreatment, Concept, ConceptAngle, Hook, Treatment } from '../types'
import { publicationStatusFor, type AdsProvider, type MetaInsight, type PublicationStatus } from './meta'
import { addDays, normaliseError, windows } from './types'

/**
 * Bring one client's Meta campaigns, ads and daily figures into the Marketing
 * OS. Reads from Meta, writes to our own tables, sends nothing back.
 *
 * What it is careful about:
 *
 *   A campaign a person planned here is theirs. When Meta has a campaign with
 *   the same id, or - where we have no id yet - exactly the same name, the plan
 *   gets the id and keeps every field it had. Only campaigns the sync itself
 *   created are refreshed from Meta.
 *
 *   An ad is linked to a concept only through the naming convention. A name
 *   that does not parse is left unclassified for a person to reconcile; nothing
 *   is matched by resemblance.
 *
 *   Switched on is not delivering. Meta's status sets publication_status.
 *   Delivery comes from impressions and from nothing else, so an ACTIVE ad with
 *   no impressions ends as "published, no delivery".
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
  /** First and last day, inclusive, 'YYYY-MM-DD'. Default: the last 7 days. */
  since?: string
  until?: string
  /** Recorded on the run. A fixture provider is recorded as 'fixture' whatever is asked for. */
  mode?: 'live' | 'fixture'
  startedBy?: string | null
  today?: string
  /** Removed from any error text before it is stored. */
  secrets?: string[]
}

export interface SyncStats {
  window: { since: string; until: string }
  campaigns_seen: number; campaigns_created: number; campaigns_linked: number
  ads_seen: number; ads_created: number; ads_linked_to_concept: number; ads_unclassified: number
  figures_written: number; figures_unmatched: number
  status_kept_manual: number; no_delivery: number
  usage_pct: number | null
}

export interface SyncResult { runId: string; status: 'ok' | 'failed'; mode: 'live' | 'fixture'; stats: SyncStats | null; error: string | null }

type CampaignRow = { id: string; name: string; platform: string; external_id: string | null; data_source: string }
type AdRow = {
  id: string; name: string; campaign_id: string; external_id: string | null; concept_id: string | null; publication_status: string
  delivery_status: string; status_source: string; status_confirmed_at: string | null; first_delivery_on: string | null
}

const CAMPAIGN_STATUS: Record<PublicationStatus, string> = { published: 'live', paused: 'paused', archived: 'archived', unknown: 'paused', not_published: 'paused' }

export async function syncMeta(db: Db, provider: AdsProvider, client: SyncClient, options: SyncOptions = {}): Promise<SyncResult> {
  const today = options.today ?? new Date().toISOString().slice(0, 10)
  const until = options.until ?? today
  const since = options.since ?? addDays(until, -6)
  // A test double is a test double: no caller can have its run recorded as live.
  const mode = provider.mode === 'fixture' ? 'fixture' : (options.mode ?? 'live')

  const run = (await must(db.from('mkt_sync_runs').insert({
    provider: 'meta', client_id: client.id, kind: 'sync', mode, status: 'running', started_by: options.startedBy ?? null, stats: { window: { since, until } },
  }).select().single(), 'sync run')) as { id: string; started_at: string }

  try {
    if (!client.meta_ad_account) throw new Error('This client has no Meta ad account id.')
    const account = client.meta_ad_account
    const stats: SyncStats = {
      window: { since, until }, campaigns_seen: 0, campaigns_created: 0, campaigns_linked: 0, ads_seen: 0, ads_created: 0,
      ads_linked_to_concept: 0, ads_unclassified: 0, figures_written: 0, figures_unmatched: 0, status_kept_manual: 0, no_delivery: 0, usage_pct: null,
    }

    // Everything is read before anything is written, so a failure at Meta leaves our tables as they were.
    const [metaCampaigns, metaAds] = [await provider.listCampaigns(account), await provider.listAds(account)]
    const insights: MetaInsight[] = []
    for (const w of windows(since, until, 30)) insights.push(...(await provider.insights(account, { since: w.since, until: w.until, level: 'ad' })))
    stats.campaigns_seen = metaCampaigns.length
    stats.ads_seen = metaAds.length

    // ---------------------------------------------------------- campaigns
    const campaigns = (await list<CampaignRow>(db.from('mkt_campaigns').select('id, name, platform, external_id, data_source').eq('client_id', client.id), 'campaigns')).filter((c) => c.platform === 'meta')
    const campaignByExternal = new Map<string, CampaignRow>()
    for (const c of campaigns) if (c.external_id) campaignByExternal.set(c.external_id, c)

    for (const m of metaCampaigns) {
      let row = campaignByExternal.get(m.id)
      if (!row) {
        const planned = campaigns.find((c) => !c.external_id && c.name === m.name)
        if (planned) {
          // The plan gets Meta's id and nothing else: every field a person wrote stays as they wrote it.
          await must(db.from('mkt_campaigns').update({ external_id: m.id }).eq('id', planned.id).select(), 'campaign id')
          planned.external_id = m.id
          row = planned
          stats.campaigns_linked++
        }
      }
      const status = CAMPAIGN_STATUS[publicationStatusFor(m.effectiveStatus)]
      if (!row) {
        row = (await must(db.from('mkt_campaigns').insert({
          client_id: client.id, name: m.name, platform: 'meta', objective: m.objective ?? 'leads', external_id: m.id, data_source: 'sync', status,
          // Meta reports budgets in minor units of the account currency (verify for zero-decimal currencies).
          daily_budget: m.dailyBudgetMinor === null ? null : m.dailyBudgetMinor / 100,
          launch_date: m.startTime && !Number.isNaN(Date.parse(m.startTime)) ? new Date(m.startTime).toISOString().slice(0, 10) : null,
        }).select().single(), 'campaign')) as unknown as CampaignRow
        campaigns.push(row)
        stats.campaigns_created++
      } else if (row.data_source === 'sync') {
        await must(db.from('mkt_campaigns').update({
          name: m.name, objective: m.objective ?? 'leads', status, daily_budget: m.dailyBudgetMinor === null ? null : m.dailyBudgetMinor / 100,
        }).eq('id', row.id).select(), 'campaign')
      }
      campaignByExternal.set(m.id, row)
    }

    // ---------------------------------------------------------------- ads
    const ads = await list<AdRow>(db.from('mkt_ads').select('id, name, campaign_id, external_id, concept_id, publication_status, delivery_status, status_source, status_confirmed_at, first_delivery_on').eq('client_id', client.id), 'ads')
    const adByExternal = new Map<string, AdRow>()
    for (const a of ads) if (a.external_id) adByExternal.set(a.external_id, a)
    const match = await conceptMatcher(db, client.id)
    // A person who confirmed a status since we last looked knows something newer than that look did.
    const previous = (await list<{ finished_at: string | null; status: string; mode: string; kind: string }>(
      db.from('mkt_sync_runs').select('finished_at, status, mode, kind').eq('provider', 'meta').eq('client_id', client.id).eq('status', 'ok').order('finished_at', { ascending: false }).limit(20), 'previous runs',
    )).find((r) => r.kind === 'sync' && r.mode === mode && r.finished_at)
    const metaStatus = new Map<string, PublicationStatus>()

    for (const m of metaAds) {
      const campaign = m.campaignId ? campaignByExternal.get(m.campaignId) : undefined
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
          client_id: client.id, campaign_id: campaign.id, name: m.name, external_id: m.id, adset_name: m.adsetName, adset_external_id: m.adsetId,
          concept_id: linked?.conceptId ?? null, angle_id: linked?.angleId ?? null, hook_id: linked?.hookId ?? null,
          publication_status: publication, delivery_status: 'unknown', status_source: 'sync',
        }).select().single(), 'ad')) as unknown as AdRow
        ads.push(row)
        stats.ads_created++
      } else {
        const patch: Record<string, unknown> = { adset_name: m.adsetName, adset_external_id: m.adsetId }
        // Only an empty link is filled. A link a person made, or removed and remade, is never overwritten.
        if (!row.concept_id && linked) Object.assign(patch, { concept_id: linked.conceptId, angle_id: linked.angleId, hook_id: linked.hookId })
        await must(db.from('mkt_ads').update(patch).eq('id', row.id).select(), 'ad')
        if (!row.concept_id && linked) row.concept_id = linked.conceptId
      }
      adByExternal.set(m.id, row)
      metaStatus.set(row.id, publication)
      if (row.concept_id) stats.ads_linked_to_concept++
      else stats.ads_unclassified++
    }

    // ------------------------------------------------------------- figures
    const onFile = await list<{ id: string; ad_id: string | null; day: string }>(db.from('mkt_performance').select('id, ad_id, day').eq('client_id', client.id).gte('day', since).lte('day', until), 'figures')
    const figureAt = new Map(onFile.filter((f) => f.ad_id).map((f) => [`${f.ad_id}:${f.day}`, f.id]))
    const delivered = new Set<string>()
    for (const i of insights) {
      const ad = i.adId ? adByExternal.get(i.adId) : undefined
      if (!ad) { stats.figures_unmatched++; continue }
      const figures = {
        client_id: client.id, campaign_id: ad.campaign_id, ad_id: ad.id, day: i.day, spend: Math.round(i.spend * 100) / 100, impressions: i.impressions,
        reach: i.reach === null ? null : Math.round(i.reach), clicks: i.clicks, landing_views: i.landingViews === null ? null : Math.round(i.landingViews),
        platform_leads: i.platformLeads === null ? null : Math.round(i.platformLeads), source: 'sync', import_id: null,
      }
      const key = `${ad.id}:${i.day}`
      const had = figureAt.get(key)
      if (had) await must(db.from('mkt_performance').update(figures).eq('id', had).select(), 'figure')
      else {
        const row = (await must(db.from('mkt_performance').insert(figures).select().single(), 'figure')) as { id: string }
        figureAt.set(key, row.id)
      }
      if (i.impressions > 0) delivered.add(ad.id)
      stats.figures_written++
    }

    // ------------------------------------------------------------ statuses
    // Delivery first, from the figures on file. Then Meta's on/off status on top, because markDelivery
    // reads recent impressions as "published", and an ad paused yesterday is not.
    await markDelivery(db, client.id, today)
    const after = await list<AdRow>(db.from('mkt_ads').select('id, name, campaign_id, external_id, concept_id, publication_status, delivery_status, status_source, status_confirmed_at, first_delivery_on').eq('client_id', client.id), 'ads')
    for (const ad of after) {
      const publication = metaStatus.get(ad.id)
      if (!publication) continue
      const confirmedSince = ad.status_source === 'manual' && ad.status_confirmed_at && (!previous?.finished_at || ad.status_confirmed_at > previous.finished_at)
      if (confirmedSince) { stats.status_kept_manual++; continue }
      const patch: Record<string, unknown> = {}
      if (publication !== 'unknown' && (ad.publication_status !== publication || ad.status_source !== 'sync')) Object.assign(patch, { publication_status: publication, status_source: 'sync' })
      const published = publication === 'published'
      let delivery = ad.delivery_status
      // Nothing was ever shown, and it is switched on: that is "no delivery", stated, not left as unknown.
      if (published && !delivered.has(ad.id) && !ad.first_delivery_on) delivery = 'no_delivery'
      // Switched off at Meta cannot be delivering, whatever last week's impressions suggest.
      if ((publication === 'paused' || publication === 'archived') && delivery === 'delivering') delivery = 'stopped'
      if (delivery !== ad.delivery_status) patch.delivery_status = delivery
      if (delivery === 'no_delivery') stats.no_delivery++
      if (Object.keys(patch).length) await must(db.from('mkt_ads').update(patch).eq('id', ad.id).select(), 'ad status')
    }

    stats.usage_pct = provider.usagePct()
    await must(db.from('mkt_sync_runs').update({ status: 'ok', stats, finished_at: new Date().toISOString() }).eq('id', run.id).select(), 'sync run')
    await log(db, 'meta.synced', { type: 'sync_run', id: run.id, clientId: client.id }, { mode, campaigns: stats.campaigns_seen, ads: stats.ads_seen, figures: stats.figures_written }, 'sync')
    return { runId: run.id, status: 'ok', mode, stats, error: null }
  } catch (err) {
    const normal = normaliseError(err, options.secrets)
    // The failure is recorded even if recording it is the next thing to fail.
    await db.from('mkt_sync_runs').update({ status: 'failed', error: normal.message, stats: { window: { since, until }, error_kind: normal.kind, usage_pct: provider.usagePct() }, finished_at: new Date().toISOString() }).eq('id', run.id)
    await log(db, 'meta.sync_failed', { type: 'sync_run', id: run.id, clientId: client.id }, { mode, error_kind: normal.kind }, 'sync')
    return { runId: run.id, status: 'failed', mode, stats: null, error: normal.message }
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
