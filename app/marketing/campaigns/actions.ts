'use server'

import { amount, date, flag, nullable, run, safeBack, text } from '@/lib/marketing/actions'
import { campaignName } from '@/lib/marketing/naming'
import { MarketingError, getSettings, list, log, markDelivery, must, type Db } from '@/lib/marketing/service'
import { CAMPAIGN_STATUS_LABELS, type Ad, type Asset, type Campaign, type Client, type ClientTreatment, type ConceptAngle, type Hook, type Treatment } from '@/lib/marketing/types'
import { CHECKLIST, DELIVERY, PLATFORMS, PUBLICATION, STRUCTURE_FIELDS, uuidOrNull } from './plan'

/**
 * Campaign plans, the ads that carry creatives, and figures entered by hand.
 *
 * Nothing here talks to Meta. "Record as published" records that a person
 * launched the campaign in Ads Manager; a publication or delivery status is what a person
 * saw there. Every action runs as the signed-in member of staff, so row level
 * security and the approval trigger on mkt_campaigns decide what is allowed.
 */

const LIST = '/marketing/campaigns'
const page = (id: string) => `${LIST}/${id}`

function url(form: FormData, name: string): string | null {
  const raw = nullable(form, name)
  if (raw && !/^https?:\/\/\S+$/i.test(raw)) throw new MarketingError('A landing URL starts with http:// or https://.')
  return raw
}

function planFields(form: FormData) {
  const platform = text(form, 'platform') || 'meta'
  if (!PLATFORMS.some(([key]) => key === platform)) throw new MarketingError('Choose a platform.')
  const launch = date(form, 'launch_date')
  const review = date(form, 'review_date')
  if (launch && review && review < launch) throw new MarketingError('The review date is before the launch date.')
  return {
    platform,
    objective: text(form, 'objective') || 'leads',
    geo: nullable(form, 'geo'),
    eligibility: nullable(form, 'eligibility'),
    monthly_budget: amount(form, 'monthly_budget'),
    daily_budget: amount(form, 'daily_budget'),
    landing_url: url(form, 'landing_url'),
    conversion_event: nullable(form, 'conversion_event'),
    tracking_note: nullable(form, 'tracking_note'),
    risks: nullable(form, 'risks'),
    launch_date: launch,
    review_date: review,
    owner_id: uuidOrNull(text(form, 'owner_id')),
    structure: Object.fromEntries(STRUCTURE_FIELDS.map(([key]) => [key, text(form, `structure_${key}`)])),
  }
}

async function campaignOf(db: Db, id: string): Promise<Campaign> {
  const row = (await must(db.from('mkt_campaigns').select('*').eq('id', id).maybeSingle(), 'campaign')) as unknown as Campaign | null
  if (!row) throw new MarketingError('That campaign does not exist.')
  return row
}

/** The recommended name for a plan, from codes that do not change when display names do. */
async function recommendedName(db: Db, client: Client, clientTreatmentId: string | null, objective: string, geo: string | null): Promise<string | null> {
  if (!clientTreatmentId) return null
  const ct = (await must(db.from('mkt_client_treatments').select('*').eq('id', clientTreatmentId).eq('client_id', client.id).maybeSingle(), 'client treatment')) as unknown as ClientTreatment | null
  if (!ct) throw new MarketingError('That treatment is not assigned to this client.')
  const treatment = (await must(db.from('mkt_treatments').select('*').eq('id', ct.treatment_id).maybeSingle(), 'treatment')) as unknown as Treatment | null
  const settings = await getSettings(db)
  return treatment ? campaignName(settings.agency_code, client.code, treatment.code, objective, geo) : null
}

export async function createCampaign(form: FormData) {
  await run(safeBack(text(form, 'back'), `${LIST}?new=1`), 'write', async ({ db }) => {
    const client = (await must(db.from('mkt_clients').select('*').eq('id', text(form, 'client_id')).maybeSingle(), 'client')) as unknown as Client | null
    if (!client) throw new MarketingError('Choose a client.')
    const fields = planFields(form)
    const clientTreatmentId = uuidOrNull(text(form, 'client_treatment_id'))
    const name = text(form, 'name') || (await recommendedName(db, client, clientTreatmentId, fields.objective, fields.geo))
    if (!name) throw new MarketingError('Give the campaign a name, or choose a treatment so one can be suggested.')
    const row = (await must(db.from('mkt_campaigns').insert({
      ...fields, client_id: client.id, client_treatment_id: clientTreatmentId, name, status: 'draft', data_source: 'manual', checklist: {},
    }).select('id').single(), 'campaign')) as { id: string }
    await log(db, 'campaign.planned', { type: 'campaign', id: row.id, clientId: client.id }, { platform: fields.platform, objective: fields.objective })
    return { to: page(row.id), ok: 'Campaign plan created. Nothing has been published.' }
  })
}

export async function updateCampaign(form: FormData) {
  const id = text(form, 'id')
  await run(page(id), 'write', async ({ db }) => {
    const campaign = await campaignOf(db, id)
    const name = text(form, 'name')
    if (!name) throw new MarketingError('A campaign needs a name.')
    const clientTreatmentId = uuidOrNull(text(form, 'client_treatment_id'))
    if (clientTreatmentId) {
      const ct = await must(db.from('mkt_client_treatments').select('id').eq('id', clientTreatmentId).eq('client_id', campaign.client_id).maybeSingle(), 'client treatment')
      if (!ct) throw new MarketingError('That treatment is not assigned to this client.')
    }
    await must(db.from('mkt_campaigns').update({
      ...planFields(form), name, client_treatment_id: clientTreatmentId, external_id: nullable(form, 'external_id'), updated_at: new Date().toISOString(),
    }).eq('id', id).select(), 'campaign')
    await log(db, 'campaign.edited', { type: 'campaign', id, clientId: campaign.client_id })
    return { ok: 'Plan saved.' }
  })
}

export async function applyRecommendedName(form: FormData) {
  const id = text(form, 'id')
  await run(page(id), 'write', async ({ db }) => {
    const campaign = await campaignOf(db, id)
    const client = (await must(db.from('mkt_clients').select('*').eq('id', campaign.client_id).maybeSingle(), 'client')) as unknown as Client
    const name = await recommendedName(db, client, campaign.client_treatment_id, campaign.objective, campaign.geo)
    if (!name) throw new MarketingError('Choose a treatment for this campaign first; the recommended name is built from its code.')
    await must(db.from('mkt_campaigns').update({ name, updated_at: new Date().toISOString() }).eq('id', id).select(), 'campaign name')
    await log(db, 'campaign.renamed', { type: 'campaign', id, clientId: campaign.client_id }, { convention: true })
    return { ok: 'Renamed here. Rename it in Ads Manager as well: this application does not change anything on Meta.' }
  })
}

export async function saveChecklist(form: FormData) {
  const id = text(form, 'id')
  await run(`${page(id)}#checklist`, 'write', async ({ db }) => {
    const campaign = await campaignOf(db, id)
    const checklist = Object.fromEntries(CHECKLIST.map(([key]) => [key, flag(form, `check_${key}`)]))
    await must(db.from('mkt_campaigns').update({ checklist, updated_at: new Date().toISOString() }).eq('id', id).select(), 'checklist')
    await log(db, 'campaign.checklist', { type: 'campaign', id, clientId: campaign.client_id }, { done: Object.values(checklist).filter(Boolean).length, of: CHECKLIST.length })
    return { ok: 'Checklist saved.' }
  })
}

/**
 * The steps a person can take. The database (app.mkt_campaign_workflow, 0039)
 * enforces the same transitions whatever the screen offers: a campaign made
 * here reaches "published" only through approval by an approver, and one
 * recorded from the platform is never approved as it is. `scope` says which
 * kind of campaign a step is for: ours (made here, or adopted), or external.
 */
const TRANSITIONS: Record<string, { scope: 'ours' | 'external' | 'both'; from: Campaign['status'][]; to: Campaign['status']; permission: 'write' | 'approve'; ok: string }> = {
  submit: { scope: 'ours', from: ['draft'], to: 'awaiting_approval', permission: 'write', ok: 'Sent for approval.' },
  approve: { scope: 'ours', from: ['awaiting_approval'], to: 'approved', permission: 'approve', ok: 'Plan approved. It is not published until the team launches it in Ads Manager and records that here.' },
  ready: { scope: 'ours', from: ['approved'], to: 'ready', permission: 'write', ok: 'Marked ready to publish.' },
  publish: { scope: 'ours', from: ['ready'], to: 'published', permission: 'write', ok: 'Recorded as published. This application did not publish anything.' },
  pause: { scope: 'both', from: ['published'], to: 'paused', permission: 'write', ok: 'Recorded as paused. Nothing was paused at Meta.' },
  resume: { scope: 'both', from: ['paused'], to: 'published', permission: 'write', ok: 'Recorded as published again. Nothing was changed at Meta.' },
  archive: { scope: 'both', from: ['draft', 'awaiting_approval', 'approved', 'ready', 'published', 'paused'], to: 'archived', permission: 'write', ok: 'Archived.' },
  draft: { scope: 'ours', from: ['awaiting_approval', 'approved', 'ready', 'paused', 'archived'], to: 'draft', permission: 'write', ok: 'Back to draft. It needs approval again before it is published.' },
  adopt: { scope: 'external', from: ['published', 'paused'], to: 'awaiting_approval', permission: 'write', ok: 'Adopted into the workflow and sent for approval. From now on it is recorded as published again only after an approver approves it.' },
}

const isOurs = (c: Pick<Campaign, 'origin' | 'adopted_at'>) => c.origin === 'internal' || Boolean(c.adopted_at)

export async function setCampaignStatus(form: FormData) {
  const id = text(form, 'id')
  const step = TRANSITIONS[text(form, 'step')]
  await run(page(id), step?.permission ?? 'write', async ({ db }) => {
    if (!step) throw new MarketingError('Unknown step.')
    const campaign = await campaignOf(db, id)
    const ours = isOurs(campaign)
    if ((step.scope === 'ours' && !ours) || (step.scope === 'external' && ours)) {
      throw new MarketingError(ours ? 'That step is for a campaign recorded from the platform.' : 'This campaign was already running at the platform and is not internally approved. Adopt it into the workflow first.')
    }
    if (!step.from.includes(campaign.status)) throw new MarketingError(`A campaign that is ${CAMPAIGN_STATUS_LABELS[campaign.status]?.toLowerCase() ?? campaign.status} cannot take that step.`)
    if (step.to === 'approved') {
      const open = CHECKLIST.filter(([key]) => campaign.checklist?.[key] !== true)
      if (open.length) throw new MarketingError(`The launch checklist is not complete: ${open.length} item${open.length === 1 ? '' : 's'} still open (${open[0][1]}${open.length > 1 ? ', …' : ''}).`)
    }
    // Who approved is the database's to record (the signed-in person); nothing here sends it.
    await must(db.from('mkt_campaigns').update({ status: step.to, updated_at: new Date().toISOString() }).eq('id', id).select(), 'campaign status')
    await log(db, `campaign.${text(form, 'step')}`, { type: 'campaign', id, clientId: campaign.client_id }, { from: campaign.status, to: step.to, origin: campaign.origin, manual_statement: step.to === 'published' })
    return { ok: step.ok }
  })
}

/** A person has looked at a campaign that was already running at the platform. Recorded with who and when; it is not approval. */
export async function markCampaignReviewed(form: FormData) {
  const id = text(form, 'id')
  await run(page(id), 'approve', async ({ db }) => {
    const campaign = await campaignOf(db, id)
    if (campaign.origin !== 'external') throw new MarketingError('Only a campaign recorded from the platform is marked as reviewed. A campaign made here is approved instead.')
    const reviewed = text(form, 'reviewed') !== 'no'
    await must(db.from('mkt_campaigns').update({ review_status: reviewed ? 'reviewed' : 'not_reviewed', updated_at: new Date().toISOString() }).eq('id', id).select(), 'campaign review')
    await log(db, reviewed ? 'campaign.reviewed' : 'campaign.review_withdrawn', { type: 'campaign', id, clientId: campaign.client_id })
    return { ok: reviewed ? 'Recorded as reviewed. It is still not internally approved.' : 'Review withdrawn.' }
  })
}

// ---------------------------------------------------------------------- ads
/** What an ad is an ad OF. From the chosen asset when there is one; otherwise from what the person linked by hand. */
async function classification(db: Db, clientId: string, form: FormData): Promise<{ links: Partial<Ad>; suggestedName: string | null }> {
  const assetId = uuidOrNull(text(form, 'asset_id'))
  if (assetId) {
    const asset = (await must(db.from('mkt_assets').select('*').eq('id', assetId).maybeSingle(), 'asset')) as unknown as Asset | null
    if (!asset || asset.client_id !== clientId) throw new MarketingError('That creative does not belong to this client.')
    if (asset.status !== 'approved' && asset.status !== 'ready') throw new MarketingError('Only an approved creative can be put on an ad. Approve it in the creative library first.')
    if (asset.concept_id) return { links: { asset_id: asset.id, brief_id: asset.brief_id, concept_id: asset.concept_id, angle_id: asset.angle_id, hook_id: asset.hook_id }, suggestedName: asset.code ?? asset.title }
    // A creative recorded without a brief says nothing about its concept; then the codes the person typed do,
    // rather than the ad staying unclassified for as long as it carries this creative.
    const typed = await byCodes(db, clientId, form)
    return { links: { ...typed, asset_id: asset.id, brief_id: asset.brief_id }, suggestedName: asset.code ?? asset.title }
  }
  return { links: await byCodes(db, clientId, form), suggestedName: null }
}

async function byCodes(db: Db, clientId: string, form: FormData): Promise<Partial<Ad>> {
  // Concepts and hooks are named by their codes: a page with twenty ads cannot carry twenty selects of every hook.
  const conceptCode = text(form, 'concept_code').toUpperCase()
  const hookCode = text(form, 'hook_code').toUpperCase()
  let conceptId: string | null = null
  let hookId: string | null = null
  const conceptByCode = async (code: string) => {
    const row = (await must(db.from('mkt_concepts').select('id, client_id').eq('code', code).maybeSingle(), 'concept')) as { id: string; client_id: string | null } | null
    if (!row || (row.client_id && row.client_id !== clientId)) throw new MarketingError(`There is no concept with the code "${code}" for this client.`)
    return row.id
  }
  if (conceptCode) conceptId = await conceptByCode(conceptCode)
  if (hookCode) {
    const cut = hookCode.lastIndexOf('-')
    if (cut < 1) throw new MarketingError(`"${hookCode}" is not a hook code. A hook code is its concept's code and the hook's own, for example INV-A04-C02-H01.`)
    // A hook has exactly one concept, so choosing the hook alone is enough.
    const ofConcept = await conceptByCode(hookCode.slice(0, cut))
    if (conceptId && conceptId !== ofConcept) throw new MarketingError('That hook belongs to a different concept.')
    const hook = (await must(db.from('mkt_hooks').select('*').eq('concept_id', ofConcept).eq('short_code', hookCode.slice(cut + 1)).maybeSingle(), 'hook')) as unknown as Hook | null
    if (!hook) throw new MarketingError(`There is no hook with the code "${hookCode}".`)
    conceptId = ofConcept
    hookId = hook.id
  }
  if (!conceptId) return { asset_id: null, brief_id: null, concept_id: null, angle_id: null, hook_id: null }
  const angles = await list<ConceptAngle>(db.from('mkt_concept_angles').select('*').eq('concept_id', conceptId), 'concept angles')
  return { asset_id: null, brief_id: null, concept_id: conceptId, hook_id: hookId, angle_id: (angles.find((l) => l.is_primary) ?? angles[0])?.angle_id ?? null }
}

const adIdentifiers = (form: FormData) => ({
  external_id: nullable(form, 'external_id'),
  adset_name: nullable(form, 'adset_name'),
  adset_external_id: nullable(form, 'adset_external_id'),
})

export async function addAd(form: FormData) {
  const campaignId = text(form, 'campaign_id')
  await run(`${page(campaignId)}#ads`, 'write', async ({ db }) => {
    const campaign = await campaignOf(db, campaignId)
    const { links, suggestedName } = await classification(db, campaign.client_id, form)
    const name = text(form, 'name') || suggestedName
    if (!name) throw new MarketingError('Give the ad a name, or choose a creative so its code can be used.')
    const row = (await must(db.from('mkt_ads').insert({
      ...links, ...adIdentifiers(form), client_id: campaign.client_id, campaign_id: campaign.id, name,
      publication_status: 'not_published', delivery_status: 'unknown', status_source: 'manual',
    }).select('id').single(), 'ad')) as { id: string }
    await log(db, 'ad.added', { type: 'ad', id: row.id, clientId: campaign.client_id }, { campaign_id: campaign.id, classified: Boolean(links.concept_id) })
    return { ok: 'Ad recorded as not published. Record its status once it exists in Ads Manager.' }
  })
}

async function adOf(db: Db, id: string): Promise<Ad> {
  const ad = (await must(db.from('mkt_ads').select('*').eq('id', id).maybeSingle(), 'ad')) as unknown as Ad | null
  if (!ad) throw new MarketingError('That ad does not exist.')
  return ad
}

/** Reconciliation: say what an imported or hand-entered ad actually is. */
export async function classifyAd(form: FormData) {
  const id = text(form, 'id')
  const back = safeBack(text(form, 'back'), LIST)
  await run(back, 'write', async ({ db }) => {
    const ad = await adOf(db, id)
    const { links } = await classification(db, ad.client_id, form)
    const name = text(form, 'name') || ad.name
    await must(db.from('mkt_ads').update({ ...links, ...adIdentifiers(form), name }).eq('id', id).select(), 'ad')
    await log(db, 'ad.classified', { type: 'ad', id, clientId: ad.client_id }, { classified: Boolean(links.concept_id), has_external_id: Boolean(text(form, 'external_id')) })
    return { ok: links.concept_id ? 'Ad linked to its concept.' : 'Ad saved. It is still unclassified.' }
  })
}

/**
 * Two statuses, saved together and stamped with who looked. Published is not
 * delivering: an ad can be published for a week and never be shown.
 */
export async function confirmAdStatus(form: FormData) {
  const id = text(form, 'id')
  const back = safeBack(text(form, 'back'), LIST)
  await run(back, 'write', async ({ db, session }) => {
    const ad = await adOf(db, id)
    const publication = text(form, 'publication_status')
    const delivery = text(form, 'delivery_status')
    if (!PUBLICATION.some(([key]) => key === publication) || !DELIVERY.some(([key]) => key === delivery)) throw new MarketingError('Choose both a publication status and a delivery status.')
    if (delivery === 'delivering' && publication !== 'published') throw new MarketingError('An ad that is delivering is published. Set the publication status to Published as well.')
    // The database checks the creative only when it is linked; publishing an ad that already carries an unapproved
    // one is checked here (a campaign recorded from the platform is a record of what already ran, so it is exempt).
    if (publication === 'published' && ad.publication_status !== 'published' && ad.asset_id) {
      const [asset, campaign] = await Promise.all([
        must(db.from('mkt_assets').select('status').eq('id', ad.asset_id).maybeSingle(), 'asset') as Promise<Pick<Asset, 'status'> | null>,
        ad.campaign_id ? campaignOf(db, ad.campaign_id) : Promise.resolve(null),
      ])
      const recorded = campaign?.origin === 'external' && !campaign.adopted_at
      if (!recorded && asset && asset.status !== 'approved' && asset.status !== 'ready') {
        throw new MarketingError('This ad carries a creative that is not approved, so it cannot be recorded as published. Approve the creative first, or choose an approved one under "Save classification".')
      }
    }
    await must(db.from('mkt_ads').update({
      publication_status: publication, delivery_status: delivery, status_source: 'manual', status_confirmed_by: session.id, status_confirmed_at: new Date().toISOString(),
    }).eq('id', id).select(), 'ad status')
    await log(db, 'ad.status_confirmed', { type: 'ad', id, clientId: ad.client_id }, { publication, delivery })
    return { ok: 'Status confirmed.' }
  })
}

export async function removeAd(form: FormData) {
  const id = text(form, 'id')
  const back = safeBack(text(form, 'back'), LIST)
  await run(back, 'write', async ({ db }) => {
    const ad = await adOf(db, id)
    const figures = await list<{ id: string }>(db.from('mkt_performance').select('id').eq('ad_id', id).limit(1), 'figures')
    if (figures.length) throw new MarketingError('This ad has delivery figures on file. Archive it with the publication status instead of removing it, so the figures keep their ad.')
    await must(db.from('mkt_ads').delete().eq('id', id), 'ad')
    await log(db, 'ad.removed', { type: 'ad', id, clientId: ad.client_id }, { campaign_id: ad.campaign_id })
    return { ok: 'Ad removed.' }
  })
}

function whole(form: FormData, name: string, required: boolean): number | null {
  const value = amount(form, name)
  if (value === null) {
    if (required) throw new MarketingError(`Enter ${name.replace('_', ' ')}.`)
    return null
  }
  if (!Number.isInteger(value)) throw new MarketingError(`${name.replace('_', ' ')} is a whole number.`)
  return value
}

/** One ad, one day, typed in. The same day entered again replaces the figure; it never adds to it. */
export async function saveDayFigures(form: FormData) {
  const back = safeBack(text(form, 'back'), LIST)
  await run(back, 'write', async ({ db }) => {
    const ad = await adOf(db, text(form, 'ad_id'))
    const day = date(form, 'day')
    if (!day) throw new MarketingError('Choose the day these figures are for.')
    if (day > new Date().toISOString().slice(0, 10)) throw new MarketingError('That day has not happened yet.')
    const impressions = whole(form, 'impressions', true)!
    const clicks = whole(form, 'clicks', false) ?? 0
    if (clicks > impressions) throw new MarketingError('There cannot be more clicks than impressions.')
    const figures = {
      client_id: ad.client_id, campaign_id: ad.campaign_id, ad_id: ad.id, day, spend: amount(form, 'spend') ?? 0, impressions, clicks,
      reach: whole(form, 'reach', false), landing_views: whole(form, 'landing_views', false), platform_leads: whole(form, 'platform_leads', false),
      source: 'manual', import_id: null,
    }
    // The unique index is partial, which an upsert cannot name, so look first.
    const had = (await must(db.from('mkt_performance').select('id, source').eq('ad_id', ad.id).eq('day', day).maybeSingle(), 'existing figure')) as { id: string; source: string } | null
    if (had) await must(db.from('mkt_performance').update(figures).eq('id', had.id).select(), 'figure')
    else await must(db.from('mkt_performance').insert(figures), 'figure')
    await markDelivery(db, ad.client_id)
    await log(db, 'performance.entered', { type: 'ad', id: ad.id, clientId: ad.client_id }, { day, replaced: had?.source ?? null })
    return { ok: had ? `Figures for ${day} replaced (they were ${had.source === 'manual' ? 'entered by hand' : `from ${had.source}`}).` : `Figures for ${day} saved.` }
  })
}
