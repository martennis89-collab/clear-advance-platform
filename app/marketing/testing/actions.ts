'use server'

import { amount, date, flag, lines, nullable, run, text } from '@/lib/marketing/actions'
import { MarketingError, evaluateExperiment, getSettings, list, log, must, type Db } from '@/lib/marketing/service'
import { EXPERIMENT_CATEGORIES, type Client, type ConceptAngle, type Experiment, type ExperimentVariant } from '@/lib/marketing/types'
import { uuidOrNull } from '../campaigns/plan'
import { loadExperimentFigures, snapshotOf } from './figures'
import { DESIGNS, EVALUATION_STATUSES, PRIMARY_METRICS } from './templates'

/**
 * Experiments: writing the question down before the money is spent, and
 * recording what a person concluded afterwards.
 *
 * Nothing here decides an outcome. The evidence assessment is shown as a
 * suggestion; `evaluate` stores what the person chose, with the figures they
 * were looking at frozen beside it.
 */

const LIST = '/marketing/testing'
const page = (id: string) => `${LIST}/${id}`

async function experimentOf(db: Db, id: string): Promise<Experiment> {
  const row = (await must(db.from('mkt_experiments').select('*').eq('id', id).maybeSingle(), 'experiment')) as unknown as Experiment | null
  if (!row) throw new MarketingError('That experiment does not exist.')
  return row
}

async function conceptByCode(db: Db, code: string, clientId: string): Promise<string | null> {
  if (!code) return null
  const row = (await must(db.from('mkt_concepts').select('id, client_id').eq('code', code.toUpperCase()).maybeSingle(), 'concept')) as { id: string; client_id: string | null } | null
  if (!row || (row.client_id && row.client_id !== clientId)) throw new MarketingError(`There is no concept with the code "${code}" for this client.`)
  return row.id
}

/** A record named in a form must be this client's: a select can be edited in the browser. */
async function ownedBy(db: Db, table: string, id: string | null, clientId: string, what: string): Promise<string | null> {
  if (!id) return null
  const row = (await must(db.from(table).select('id, client_id').eq('id', id).maybeSingle(), what)) as { id: string; client_id: string | null } | null
  if (!row || row.client_id !== clientId) throw new MarketingError(`That ${what} does not belong to this client.`)
  return row.id
}

async function definition(db: Db, form: FormData, clientId: string) {
  const title = text(form, 'title')
  if (!title) throw new MarketingError('Give the experiment a title.')
  const category = text(form, 'category')
  if (!(EXPERIMENT_CATEGORIES as readonly string[]).includes(category)) throw new MarketingError('Choose what kind of test this is.')
  const design = text(form, 'design') || 'observational'
  if (!DESIGNS.some(([key]) => key === design)) throw new MarketingError('Choose a design: observational or controlled.')
  const metric = text(form, 'primary_metric')
  if (!PRIMARY_METRICS.some(([key]) => key === metric)) throw new MarketingError('Choose the primary metric.')
  const start = date(form, 'start_date')
  const review = date(form, 'review_date')
  if (start && review && review < start) throw new MarketingError('The review date is before the start date.')

  const clientTreatmentId = await ownedBy(db, 'mkt_client_treatments', uuidOrNull(text(form, 'client_treatment_id')), clientId, 'treatment')
  const conceptId = await conceptByCode(db, text(form, 'concept_code'), clientId)
  let angleId = uuidOrNull(text(form, 'angle_id'))
  if (conceptId && !angleId) {
    const links = await list<ConceptAngle>(db.from('mkt_concept_angles').select('*').eq('concept_id', conceptId), 'concept angles')
    angleId = (links.find((l) => l.is_primary) ?? links[0])?.angle_id ?? null
  }
  return {
    title, category, design, primary_metric: metric,
    client_treatment_id: clientTreatmentId,
    campaign_id: await ownedBy(db, 'mkt_campaigns', uuidOrNull(text(form, 'campaign_id')), clientId, 'campaign'),
    angle_id: angleId, concept_id: conceptId,
    hypothesis: text(form, 'hypothesis'), objective: text(form, 'objective'),
    secondary_metrics: lines(form, 'secondary_metrics'),
    baseline: nullable(form, 'baseline'), budget: amount(form, 'budget'),
    start_date: start, review_date: review,
    decision_rule: text(form, 'decision_rule'), confounders: text(form, 'confounders'),
    owner_id: uuidOrNull(text(form, 'owner_id')),
  }
}

export async function createExperiment(form: FormData) {
  await run(`${LIST}?new=1`, 'write', async ({ db }) => {
    const client = (await must(db.from('mkt_clients').select('*').eq('id', text(form, 'client_id')).maybeSingle(), 'client')) as unknown as Client | null
    if (!client) throw new MarketingError('Choose a client.')
    const fields = await definition(db, form, client.id)
    // The playbook version the question was written against, so a later version of the playbook does not rewrite what was tested.
    const ct = fields.client_treatment_id
      ? ((await must(db.from('mkt_client_treatments').select('playbook_version').eq('id', fields.client_treatment_id).maybeSingle(), 'client treatment')) as { playbook_version: number } | null)
      : null
    const row = (await must(db.from('mkt_experiments').insert({ ...fields, client_id: client.id, status: 'draft', playbook_version: ct?.playbook_version ?? null }).select('id').single(), 'experiment')) as { id: string }
    await log(db, 'experiment.created', { type: 'experiment', id: row.id, clientId: client.id }, { category: fields.category, design: fields.design, primary_metric: fields.primary_metric })
    return { to: page(row.id), ok: 'Experiment drafted. Add its variants next.' }
  })
}

export async function updateExperiment(form: FormData) {
  const id = text(form, 'id')
  await run(page(id), 'write', async ({ db }) => {
    const experiment = await experimentOf(db, id)
    if (experiment.status === 'completed') throw new MarketingError('A completed experiment is a record of what was tested and concluded; its definition is no longer edited.')
    const fields = await definition(db, form, experiment.client_id)
    await must(db.from('mkt_experiments').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', id).select(), 'experiment')
    await log(db, 'experiment.edited', { type: 'experiment', id, clientId: experiment.client_id }, { status: experiment.status, design: fields.design })
    return { ok: 'Saved.' }
  })
}

const STEPS: Record<string, { from: Experiment['status'][]; to: Experiment['status']; ok: string }> = {
  plan: { from: ['draft'], to: 'planned', ok: 'Planned.' },
  start: { from: ['draft', 'planned'], to: 'running', ok: 'Recorded as running. The ads themselves are started in Ads Manager.' },
  review: { from: ['running'], to: 'in_review', ok: 'Sent for review. Record the evaluation below.' },
  resume: { from: ['in_review'], to: 'running', ok: 'Back to running.' },
  cancel: { from: ['draft', 'planned', 'running', 'in_review'], to: 'cancelled', ok: 'Cancelled.' },
  reopen: { from: ['cancelled'], to: 'draft', ok: 'Back to draft.' },
}

export async function setExperimentStatus(form: FormData) {
  const id = text(form, 'id')
  await run(page(id), 'write', async ({ db }) => {
    const step = STEPS[text(form, 'step')]
    if (!step) throw new MarketingError('Unknown step.')
    const experiment = await experimentOf(db, id)
    if (!step.from.includes(experiment.status)) throw new MarketingError(`An experiment that is ${experiment.status.replace('_', ' ')} cannot take that step.`)
    const patch: Record<string, unknown> = { status: step.to, updated_at: new Date().toISOString() }
    if (step.to === 'running' && experiment.status !== 'in_review') {
      const variants = await list<{ id: string }>(db.from('mkt_experiment_variants').select('id').eq('experiment_id', id), 'variants')
      const missing = [
        !experiment.hypothesis.trim() && 'a hypothesis',
        !experiment.primary_metric && 'a primary metric',
        !experiment.review_date && 'a review date',
        !variants.length && 'at least one variant',
      ].filter(Boolean)
      if (missing.length) throw new MarketingError(`An experiment cannot start without ${missing.join(', ')}. Without them there is nothing to judge it against.`)
      const today = new Date().toISOString().slice(0, 10)
      if (!experiment.start_date) patch.start_date = today
      if (experiment.review_date! < (experiment.start_date ?? today)) throw new MarketingError('The review date is before the start date.')
    }
    await must(db.from('mkt_experiments').update(patch).eq('id', id).select(), 'experiment status')
    await log(db, `experiment.${step.to}`, { type: 'experiment', id, clientId: experiment.client_id }, { from: experiment.status })
    return { ok: step.ok }
  })
}

export async function addVariant(form: FormData) {
  const id = text(form, 'experiment_id')
  await run(`${page(id)}#variants`, 'write', async ({ db }) => {
    const experiment = await experimentOf(db, id)
    if (experiment.status === 'completed') throw new MarketingError('A completed experiment keeps the variants it was evaluated on.')
    const label = text(form, 'label')
    if (!label) throw new MarketingError('Give the variant a label, for example "A: current creative".')
    const clientId = experiment.client_id
    let conceptId = await conceptByCode(db, text(form, 'concept_code'), clientId)
    let hookId: string | null = null
    const hookCode = text(form, 'hook_code').toUpperCase()
    if (hookCode) {
      const cut = hookCode.lastIndexOf('-')
      const ofConcept = cut > 0 ? await conceptByCode(db, hookCode.slice(0, cut), clientId) : null
      if (!ofConcept) throw new MarketingError(`"${hookCode}" is not a hook code. A hook code is its concept's code and the hook's own, for example INV-A04-C02-H01.`)
      if (conceptId && conceptId !== ofConcept) throw new MarketingError('That hook belongs to a different concept.')
      const hook = (await must(db.from('mkt_hooks').select('id').eq('concept_id', ofConcept).eq('short_code', hookCode.slice(cut + 1)).maybeSingle(), 'hook')) as { id: string } | null
      if (!hook) throw new MarketingError(`There is no hook with the code "${hookCode}".`)
      conceptId = ofConcept
      hookId = hook.id
    }
    const adId = await ownedBy(db, 'mkt_ads', uuidOrNull(text(form, 'ad_id')), clientId, 'ad')
    if (adId) {
      const taken = await list<Pick<ExperimentVariant, 'id'>>(db.from('mkt_experiment_variants').select('id').eq('experiment_id', id).eq('ad_id', adId), 'variants')
      if (taken.length) throw new MarketingError('That ad is already a variant of this experiment. Two variants reading the same ad would show the same figures twice.')
    }
    const isControl = flag(form, 'is_control')
    // One control at most: the one the others are compared with.
    if (isControl) await must(db.from('mkt_experiment_variants').update({ is_control: false }).eq('experiment_id', id).eq('is_control', true).select(), 'control')
    const row = (await must(db.from('mkt_experiment_variants').insert({
      experiment_id: id, label, is_control: isControl, ad_id: adId,
      asset_id: await ownedBy(db, 'mkt_assets', uuidOrNull(text(form, 'asset_id')), clientId, 'creative'),
      offer_id: await ownedBy(db, 'mkt_offers', uuidOrNull(text(form, 'offer_id')), clientId, 'offer'),
      concept_id: conceptId, hook_id: hookId, note: nullable(form, 'note'),
    }).select('id').single(), 'variant')) as { id: string }
    await log(db, 'experiment.variant_added', { type: 'experiment', id, clientId }, { variant_id: row.id, has_ad: Boolean(adId), control: isControl })
    return { ok: adId ? 'Variant added.' : 'Variant added. It has no ad linked, so it will show no figures until one is.' }
  })
}

export async function removeVariant(form: FormData) {
  const id = text(form, 'experiment_id')
  await run(`${page(id)}#variants`, 'write', async ({ db }) => {
    const experiment = await experimentOf(db, id)
    if (experiment.status === 'completed') throw new MarketingError('A completed experiment keeps the variants it was evaluated on.')
    await must(db.from('mkt_experiment_variants').delete().eq('id', text(form, 'variant_id')).eq('experiment_id', id), 'variant')
    await log(db, 'experiment.variant_removed', { type: 'experiment', id, clientId: experiment.client_id })
    return { ok: 'Variant removed.' }
  })
}

/** A person's conclusion, with the figures they were looking at kept beside it. */
export async function evaluate(form: FormData) {
  const id = text(form, 'id')
  await run(`${page(id)}#evaluation`, 'write', async ({ db, session }) => {
    const experiment = await experimentOf(db, id)
    if (experiment.status !== 'running' && experiment.status !== 'in_review') throw new MarketingError('Only a running experiment, or one in review, can be evaluated.')
    const evidenceStatus = EVALUATION_STATUSES.find((s) => s === text(form, 'evidence_status'))
    if (!evidenceStatus) throw new MarketingError('Choose an evidence status.')
    const confidence = (['low', 'medium', 'high'] as const).find((c) => c === text(form, 'confidence'))
    if (!confidence) throw new MarketingError('Choose a confidence.')
    if (experiment.design === 'observational' && evidenceStatus === 'validated' && confidence === 'high') {
      throw new MarketingError('An observational test cannot be recorded as validated with high confidence: the platform chose who saw which ad. Record medium confidence, or run a controlled test.')
    }
    const decision = text(form, 'decision')
    if (!decision) throw new MarketingError('Say what was decided, even if the decision is to wait.')

    const client = (await must(db.from('mkt_clients').select('*').eq('id', experiment.client_id).maybeSingle(), 'client')) as unknown as Client
    const variants = await list<ExperimentVariant>(db.from('mkt_experiment_variants').select('*').eq('experiment_id', id), 'variants')
    const now = new Date().toISOString()
    const figures = await loadExperimentFigures(db, experiment, client, variants, await getSettings(db), now.slice(0, 10))
    const { learningId } = await evaluateExperiment(db, id, {
      result: text(form, 'result'), evidenceStatus, confidence, decision, learning: text(form, 'learning'), nextAction: text(form, 'next_action'),
      figures: snapshotOf(figures, experiment.design, now),
    }, session.id)
    return { ok: learningId ? 'Evaluation recorded. The learning is saved as an observation; it becomes master intelligence only if someone approves it.' : 'Evaluation recorded.' }
  })
}
