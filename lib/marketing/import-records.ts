import {
  planAdImport, planCampaignImport, planCreativeImport, planResearchImport,
  type AdRecord, type CampaignRecord, type CreativeContext, type CreativeRecord, type ExistingAd, type ExistingCampaign, type Mapping, type Plan, type RecordKind, type ResearchRow,
} from './imports'
import { MarketingError, conceptIndex, list, log, must, rollbackImport, type Db } from './service'
import type { ClientTreatment, ConceptAngle } from './types'

/**
 * The record imports against the database: what is already on file (so the
 * planner can skip it), the writes, and the rollback. Every call takes the
 * caller's own client, so it runs as the signed-in member of staff under row
 * level security; the database decides what they may add.
 *
 * Order of writes: the mkt_imports row first, then records that carry its id.
 * An import that stops half-way therefore leaves records a rollback can find.
 */

export interface RecordContext {
  campaigns: ExistingCampaign[]
  ads: ExistingAd[]
  creative: CreativeContext
  treatments: { id: string; code: string; name: string }[]
  research: Set<string>
}

export type AnyPlan =
  | (Plan<CampaignRecord> & { kind: 'campaigns' })
  | (Plan<AdRecord> & { kind: 'ads'; newCampaigns: number })
  | (Plan<CreativeRecord> & { kind: 'creatives'; needsClassification: number })
  | (Plan<ResearchRow> & { kind: 'research' })

const EMPTY_CREATIVE: CreativeContext = { clients: [], defaultClientId: null, concepts: [], hooks: [], existing: [] }

/** What is on file that the planner for this kind needs to know. Reads only. */
export async function loadRecordContext(db: Db, kind: RecordKind, clientId: string | null): Promise<RecordContext> {
  const context: RecordContext = { campaigns: [], ads: [], creative: EMPTY_CREATIVE, treatments: [], research: new Set() }
  if ((kind === 'campaigns' || kind === 'ads') && clientId) {
    context.campaigns = await list<ExistingCampaign>(db.from('mkt_campaigns').select('id, name, external_id').eq('client_id', clientId), 'campaigns')
    if (kind === 'ads') context.ads = await list<ExistingAd>(db.from('mkt_ads').select('name, external_id, campaign_id').eq('client_id', clientId), 'ads')
  }
  if (kind === 'research') {
    context.treatments = await list(db.from('mkt_treatments').select('id, code, name'), 'treatments')
    // Every saved research key: a few thousand short strings at most, and it lets the planner stay pure.
    const saved = await list<{ platform: string | null; external_ad_id: string | null }>(db.from('mkt_research').select('platform, external_ad_id').not('external_ad_id', 'is', null), 'saved research')
    for (const r of saved) if (r.external_ad_id) context.research.add(`${r.platform ?? ''}|${r.external_ad_id}`)
  }
  if (kind === 'creatives') {
    const clients = (await list<{ id: string; code: string; status: string }>(db.from('mkt_clients').select('id, code, status'), 'clients')).filter((c) => c.status !== 'archived')
    const cts = await list<ClientTreatment>(db.from('mkt_client_treatments').select('*').in('client_id', clients.map((c) => c.id)), 'client treatments')
    const playbookIds = [...new Set(cts.map((c) => c.playbook_id).filter((x): x is string => Boolean(x)))]
    const [playbooks, concepts] = playbookIds.length
      ? await Promise.all([
        list<{ id: string; treatment_id: string }>(db.from('mkt_playbooks').select('id, treatment_id').in('id', playbookIds), 'playbooks'),
        list<{ id: string; code: string; playbook_id: string; client_id: string | null }>(db.from('mkt_concepts').select('id, code, playbook_id, client_id').in('playbook_id', playbookIds).eq('archived', false), 'concepts'),
      ])
      : [[], []]
    const ids = concepts.map((c) => c.id)
    const [links, hooks] = ids.length
      ? await Promise.all([
        list<ConceptAngle>(db.from('mkt_concept_angles').select('*').in('concept_id', ids).eq('is_primary', true), 'links'),
        list<{ id: string; concept_id: string; short_code: string }>(db.from('mkt_hooks').select('id, concept_id, short_code').in('concept_id', ids).eq('archived', false), 'hooks'),
      ])
      : [[], []]
    const existing = await list<CreativeContext['existing'][number]>(db.from('mkt_assets').select('client_id, title, external_url, provider, external_job_id'), 'creatives')
    context.creative = {
      clients, defaultClientId: clientId, existing,
      concepts: cts.flatMap((ct) => concepts.filter((c) => c.playbook_id === ct.playbook_id).map((c) => ({
        clientId: ct.client_id, id: c.id, code: c.code, ownerClientId: c.client_id,
        angleId: links.find((l) => l.concept_id === c.id)?.angle_id ?? null,
        treatmentId: playbooks.find((p) => p.id === c.playbook_id)?.treatment_id ?? null,
      }))),
      hooks: hooks.map((h) => ({ conceptId: h.concept_id, id: h.id, short_code: h.short_code })),
    }
  }
  return context
}

export function planRecords(kind: RecordKind, table: string[][], mapping: Mapping | undefined, context: RecordContext): AnyPlan {
  switch (kind) {
    case 'campaigns': return { ...planCampaignImport(table, mapping, context.campaigns), kind }
    case 'ads': return { ...planAdImport(table, mapping, { campaigns: context.campaigns, ads: context.ads }), kind }
    case 'creatives': return { ...planCreativeImport(table, mapping, context.creative), kind }
    case 'research': return { ...planResearchImport(table, context.treatments, mapping, context.research), kind }
  }
}

export interface RecordImportResult { importId: string; created: number; campaignsCreated: number; skipped: number; needsClassification: number }

const chunks = <T,>(items: T[], n = 200): T[][] => Array.from({ length: Math.ceil(items.length / n) }, (_, i) => items.slice(i * n, i * n + n))

/**
 * Write a plan. Records are only ever added, each carrying the import's id:
 * what was already on file was skipped by the planner and is not touched.
 */
export async function applyRecordImport(db: Db, plan: AnyPlan, clientId: string | null, filename: string): Promise<RecordImportResult> {
  if (plan.missing.length) throw new MarketingError(`Nothing was imported: no column is mapped to ${plan.missing.join(', ')}.`)
  if (!plan.rows.length) throw new MarketingError('Nothing was imported: there is nothing new in the file.')
  if ((plan.kind === 'campaigns' || plan.kind === 'ads') && !clientId) throw new MarketingError('Choose the client these records belong to.')
  const imported = (await must(db.from('mkt_imports').insert({
    kind: plan.kind, client_id: clientId, filename: filename.slice(0, 200) || null,
    rows_total: plan.total, rows_ok: plan.rows.length, rows_error: plan.skipped.length,
    errors: plan.skipped.slice(0, 500).map((s) => ({ line: s.line, message: s.message })),
  }).select('id').single(), 'import')) as { id: string }
  const importId = imported.id
  let campaignsCreated = 0

  if (plan.kind === 'campaigns') {
    for (const part of chunks(plan.rows)) {
      await must(db.from('mkt_campaigns').insert(part.map((r) => ({
        client_id: clientId, name: r.name, platform: r.platform, objective: r.objective, external_id: r.externalId,
        daily_budget: r.dailyBudget, monthly_budget: r.monthlyBudget, launch_date: r.startDate,
        // Live at the platform is a fact about the platform. It is recorded there and nowhere near approval: approved_by stays empty.
        origin: 'external', external_status: r.externalStatus, status: r.state === 'active' ? 'published' : 'paused',
        data_source: 'import', import_id: importId,
      }))), 'campaigns')
    }
    campaignsCreated = plan.rows.length
  }

  if (plan.kind === 'ads') {
    const made = new Map<string, string>()
    for (const r of plan.rows.filter((x) => !x.campaignRef)) {
      const key = r.campaignId ? `id:${r.campaignId}` : `name:${r.campaign!.toLowerCase()}`
      if (made.has(key)) continue
      const row = (await must(db.from('mkt_campaigns').insert({
        client_id: clientId, name: r.campaign ?? r.campaignId!, external_id: r.campaignId,
        origin: 'external', external_status: null, status: 'paused', data_source: 'import', import_id: importId,
      }).select('id').single(), 'campaign')) as { id: string }
      made.set(key, row.id)
      campaignsCreated++
    }
    const concepts = await conceptIndex(db, clientId!)
    for (const part of chunks(plan.rows)) {
      await must(db.from('mkt_ads').insert(part.map((r) => {
        const match = concepts(r.name)
        return {
          client_id: clientId, campaign_id: r.campaignRef ?? made.get(r.campaignId ? `id:${r.campaignId}` : `name:${r.campaign!.toLowerCase()}`)!,
          adset_name: r.adset, adset_external_id: r.adsetId, name: r.name, external_id: r.externalId,
          concept_id: match?.conceptId ?? null, angle_id: match?.angleId ?? null, hook_id: match?.hookId ?? null,
          // What the platform says about publication is recorded; whether it delivered is for figures to show.
          publication_status: r.publication, delivery_status: 'unknown', status_source: 'import', import_id: importId,
        }
      })), 'ads')
    }
  }

  if (plan.kind === 'creatives') {
    for (const part of chunks(plan.rows)) {
      await must(db.from('mkt_assets').insert(part.map((r) => ({
        client_id: r.clientId, title: r.title, kind: r.kind, format: r.format, external_url: r.externalUrl,
        review_note: r.note ? `Imported note: ${r.note}` : null,
        concept_id: r.conceptId, angle_id: r.angleId, hook_id: r.hookId, treatment_id: r.treatmentId,
        provider: r.provider, external_job_id: r.externalJobId, tags: r.tags, rights: r.rights,
        // Never imported as approved, and never with rights confirmed: both are a person's decision on the screen that asks for them.
        rights_confirmed: false, status: 'draft', source: 'import', contains_patient: r.kind === 'patient', import_id: importId,
      }))), 'creatives')
    }
  }

  if (plan.kind === 'research') {
    for (const part of chunks(plan.rows)) {
      await must(db.from('mkt_research').insert(part.map(({ line: _line, ...row }) => ({ ...row, source: 'import', import_id: importId }))), 'research rows')
    }
  }

  const needsClassification = plan.kind === 'creatives' ? plan.needsClassification : 0
  await log(db, `${plan.kind === 'research' ? 'research' : plan.kind.replace(/s$/, '')}.imported`, { type: 'import', id: importId, clientId }, {
    kind: plan.kind, rows: plan.rows.length, skipped: plan.skipped.length, campaigns_created: campaignsCreated, needs_classification: needsClassification,
  })
  return { importId, created: plan.rows.length, campaignsCreated, skipped: plan.skipped.length, needsClassification }
}

/**
 * Undo a record import. Campaigns, ads and research are the shared rollback's
 * (`rollbackImport`, which runs mkt_rollback_import): it removes what the
 * import created unless something has come to depend on it, and decides who
 * may roll back. Creatives are not in it, so they are removed here, after it
 * has succeeded and under the same rule: a creative someone has since
 * reviewed, linked to an ad or an experiment, or made a new version of, is
 * kept.
 */
export async function rollbackRecordImport(db: Db, importId: string): Promise<{ kept: number }> {
  const row = (await must(db.from('mkt_imports').select('id, kind, status').eq('id', importId).maybeSingle(), 'import')) as { id: string; kind: string; status: string } | null
  if (!row) throw new MarketingError('That import does not exist.')
  if (row.status === 'rolled_back') throw new MarketingError('That import was already rolled back.')
  const before = row.kind === 'research'
    ? (await list<{ status: string }>(db.from('mkt_research').select('status').eq('import_id', importId), 'imported research')).filter((r) => r.status !== 'unreviewed').length
    : 0
  await rollbackImport(db, importId)
  if (row.kind !== 'creatives') return { kept: before }

  const assets = await list<{ id: string; status: string }>(db.from('mkt_assets').select('id, status').eq('import_id', importId), 'imported creatives')
  if (!assets.length) return { kept: 0 }
  const ids = assets.map((a) => a.id)
  const [ads, variants, children] = await Promise.all([
    list<{ asset_id: string }>(db.from('mkt_ads').select('asset_id').in('asset_id', ids), 'ads using them'),
    list<{ asset_id: string }>(db.from('mkt_experiment_variants').select('asset_id').in('asset_id', ids), 'variants using them'),
    list<{ parent_id: string }>(db.from('mkt_assets').select('parent_id').in('parent_id', ids), 'later versions'),
  ])
  const used = new Set([...ads.map((a) => a.asset_id), ...variants.map((v) => v.asset_id), ...children.map((c) => c.parent_id)])
  const removable = assets.filter((a) => a.status === 'draft' && !used.has(a.id)).map((a) => a.id)
  for (const part of chunks(removable)) await must(db.from('mkt_assets').delete().in('id', part).eq('import_id', importId), 'creatives')
  await log(db, 'import.creatives_removed', { type: 'import', id: importId }, { removed: removable.length, kept: assets.length - removable.length })
  return { kept: assets.length - removable.length }
}
