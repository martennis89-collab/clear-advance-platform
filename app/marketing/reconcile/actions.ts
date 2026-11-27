'use server'

import { aiFromEnv } from '@/lib/marketing/ai/provider'
import { date, flag, many, run, safeBack, text } from '@/lib/marketing/actions'
import {
  AI_BATCH, DELIVERY, PUBLICATION, clientIndex, encodeAiSuggestions, recordHistoricalExperiment, saveAdChanges, saveAssetConcepts, suggestWithAi, unclassified, type AdChange,
} from '@/lib/marketing/reconcile'
import { MarketingError, list } from '@/lib/marketing/service'
import type { Ad } from '@/lib/marketing/types'

/**
 * Reconciliation's writes. Each one saves only the rows a person ticked, as
 * that person, and says how many it saved. A suggestion on the page is just
 * the starting value of a select: it is saved when, and only when, its row is
 * ticked and the form is sent.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const pick = (form: FormData, name: string): string | undefined => {
  const v = text(form, name)
  return UUID.test(v) ? v : undefined
}
const publicationOf = (form: FormData, name: string): Ad['publication_status'] | undefined => {
  const v = text(form, name)
  return PUBLICATION.some(([k]) => k === v) ? (v as Ad['publication_status']) : undefined
}
const deliveryOf = (form: FormData, name: string): Ad['delivery_status'] | undefined => {
  const v = text(form, name)
  return DELIVERY.some(([k]) => k === v) ? (v as Ad['delivery_status']) : undefined
}
const backOf = (form: FormData, code: string, anchor: string) => safeBack(text(form, 'back'), `/marketing/reconcile/${code}`).split('#')[0] + anchor

/** The classify and status tables. "bulk" applies the values at the top to every ticked row; "rows" saves each ticked row as it is set. */
export async function saveAdsAction(form: FormData) {
  const code = text(form, 'code').toUpperCase()
  await run(backOf(form, code, `#${text(form, 'anchor') || 'classify'}`), 'write', async ({ db, session }) => {
    const { client, index } = await clientIndex(db, code)
    const selected = [...new Set(many(form, 'sel').filter((id) => UUID.test(id)))]
    const bulk = text(form, 'mode') === 'bulk'
    const changes: AdChange[] = selected.map((adId) => {
      const key = (name: string) => (bulk ? `bulk_${name}` : `${name}_${adId}`)
      return {
        adId,
        treatmentId: pick(form, key('treatment')),
        conceptId: pick(form, key('concept')),
        angleId: pick(form, key('angle')),
        hookId: pick(form, key('hook')),
        assetId: pick(form, key('asset')),
        publication: publicationOf(form, key('pub')),
        delivery: deliveryOf(form, key('del')),
        verified: flag(form, key('verified')),
      }
    })
    if (bulk && changes.length && changes.every((c) => !c.conceptId && !c.angleId && !c.hookId && !c.assetId && !c.publication && !c.delivery && !c.verified)) {
      throw new MarketingError('Choose at least one value at the top to apply to the ticked rows.')
    }
    const saved = await saveAdChanges(db, client, index, changes, session.id)
    return { ok: saved ? `Saved ${saved} of ${selected.length} ticked ad${selected.length === 1 ? '' : 's'}.` : 'Nothing changed: the ticked ads already read like that.' }
  })
}

export async function saveAssetsAction(form: FormData) {
  const code = text(form, 'code').toUpperCase()
  await run(backOf(form, code, '#creatives'), 'write', async ({ db }) => {
    const { client, index } = await clientIndex(db, code)
    const selected = [...new Set(many(form, 'sel_asset').filter((id) => UUID.test(id)))]
    const bulk = text(form, 'mode') === 'bulk'
    const changes = selected.flatMap((assetId) => {
      const conceptId = pick(form, bulk ? 'bulk_asset_concept' : `asset_concept_${assetId}`)
      return conceptId ? [{ assetId, conceptId }] : []
    })
    if (selected.length && !changes.length) throw new MarketingError('Choose the concept for the ticked creatives.')
    // A creative's concept is part of what was approved (0039, app.mkt_asset_material): the database takes the approval away. Say so.
    const statuses = async () => list<{ id: string; status: string }>(db.from('mkt_assets').select('id, status').in('id', changes.map((c) => c.assetId)), 'creatives')
    const before = changes.length ? await statuses() : []
    const saved = await saveAssetConcepts(db, client, index, changes)
    const after = changes.length ? await statuses() : []
    const lost = before.filter((b) => (b.status === 'approved' || b.status === 'ready') && after.find((a) => a.id === b.id)?.status === 'draft').length
    return { ok: `Saved the concept on ${saved} creative${saved === 1 ? '' : 's'}.${selected.length > saved ? ` ${selected.length - saved} ticked without a concept were left as they were.` : ''}${lost ? ` ${lost} of them ${lost === 1 ? 'was' : 'were'} approved: the concept is part of what was approved, so ${lost === 1 ? 'it is a draft' : 'they are drafts'} again and need${lost === 1 ? 's' : ''} approval again. An ad keeps the version it carries.` : ''}` }
  })
}

export async function recordHistoryAction(form: FormData) {
  const code = text(form, 'code').toUpperCase()
  await run(backOf(form, code, '#history'), 'write', async ({ db, session }) => {
    const { client } = await clientIndex(db, code)
    const conceptId = pick(form, 'concept_id')
    if (!conceptId) throw new MarketingError('Choose the concept that was tested.')
    const confidence = text(form, 'confidence')
    await recordHistoricalExperiment(db, {
      clientId: client.id, conceptId, title: text(form, 'title'), from: date(form, 'from'), to: date(form, 'to'), observed: text(form, 'observed'),
      evidenceStatus: text(form, 'evidence_status') as never, confidence: confidence === 'medium' || confidence === 'high' ? confidence : 'low', source: text(form, 'source'),
    }, session.id)
    return { ok: 'Recorded as a completed historical experiment. It moves the concept\'s evidence for this client like any evaluation.' }
  })
}

/**
 * Ask the model for suggestions on the unclassified ads. The answer comes back
 * in the URL, as suggestions to confirm; nothing is saved on an ad here.
 */
export async function suggestWithAiAction(form: FormData) {
  const code = text(form, 'code').toUpperCase()
  const back = backOf(form, code, '')
  await run(back, 'write', async ({ db }) => {
    const provider = aiFromEnv()
    if (!provider) throw new MarketingError('AI is not connected. Rule-based suggestions are available with "Suggest from names".')
    const { client, index } = await clientIndex(db, code)
    const ads = (await list<Pick<Ad, 'id' | 'name' | 'campaign_id' | 'concept_id' | 'angle_id' | 'hook_id'>>(db.from('mkt_ads').select('id, name, campaign_id, concept_id, angle_id, hook_id').eq('client_id', client.id).is('concept_id', null).order('name').limit(AI_BATCH), 'ads')).filter(unclassified)
    if (!ads.length) throw new MarketingError('Every ad already has a concept. There is nothing to suggest.')
    const campaigns = await list<{ id: string; name: string }>(db.from('mkt_campaigns').select('id, name').in('id', [...new Set(ads.map((a) => a.campaign_id))]), 'campaigns')
    const got = await suggestWithAi(db, provider, ads.map((a) => ({ id: a.id, name: a.name, campaign: campaigns.find((c) => c.id === a.campaign_id)?.name ?? null })), index.concepts)
    const url = new URL(back, 'http://local')
    url.searchParams.set('suggest', 'ai')
    url.searchParams.set('view', 'unclassified')
    url.searchParams.set('ai', encodeAiSuggestions(got))
    return { to: `${url.pathname}${url.search}#classify`, ok: got.length ? `The AI suggested a concept for ${got.length} of ${ads.length} ads. Check each one; tick and save the ones that are right.` : 'The AI found no ad name that clearly refers to a concept.' }
  })
}
