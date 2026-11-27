'use server'

import { date, nullable, run, text } from '@/lib/marketing/actions'
import { MarketingError, list, log, must, nextShort, rollbackImport, type Db } from '@/lib/marketing/service'
import { FORMATS, type Angle, type ClientTreatment, type Concept, type ConceptAngle, type Research, type Treatment } from '@/lib/marketing/types'
import { compareConceptDraft, type ConceptDraft } from './concept'
import { ANALYSIS_FIELDS, RESEARCH_KINDS, copiedFromSource, platformKey, webAddress } from './fields'

/**
 * Research is what the team saved, by hand or from an exported file. Nothing
 * here fetches a page or an ad library. A record is a reading of public
 * material; it is never evidence that an advertisement is profitable, and
 * turning one into a concept means writing a new idea, not carrying the
 * competitor's words across.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const id = (form: FormData, name: string): string | null => {
  const value = text(form, name)
  return UUID.test(value) ? value : null
}

async function researchOf(db: Db, researchId: string | null): Promise<Research> {
  const row = researchId ? ((await must(db.from('mkt_research').select('*').eq('id', researchId).maybeSingle(), 'research')) as unknown as Research | null) : null
  if (!row) throw new MarketingError('That research record does not exist.')
  return row
}

function url(form: FormData, name: string, label: string): string | null {
  const raw = nullable(form, name)
  if (!raw) return null
  const ok = webAddress(raw)
  if (!ok) throw new MarketingError(`${label} must be a full web address starting with https://`)
  return ok
}

export async function saveResearch(form: FormData) {
  const researchId = id(form, 'id')
  await run(researchId ? `/marketing/research/${researchId}` : '/marketing/research?new=1', 'write', async ({ db }) => {
    const existing = researchId ? await researchOf(db, researchId) : null
    const kind = text(form, 'kind') || 'competitor_ad'
    if (!RESEARCH_KINDS[kind]) throw new MarketingError('Choose what kind of record this is.')
    const firstSeen = date(form, 'first_seen')
    const lastSeen = date(form, 'last_seen')
    if (firstSeen && lastSeen && lastSeen < firstSeen) throw new MarketingError('Last seen is before first seen.')
    const activeRaw = text(form, 'active')
    const awareness = Number(text(form, 'awareness'))
    const row = {
      kind, advertiser: nullable(form, 'advertiser'), country: nullable(form, 'country'), treatment_id: id(form, 'treatment_id'), platform: platformKey(text(form, 'platform')),
      source_url: url(form, 'source_url', 'The source link'), external_ad_id: nullable(form, 'external_ad_id'), first_seen: firstSeen, last_seen: lastSeen,
      active: activeRaw === 'yes' ? true : activeRaw === 'no' ? false : null,
      copy: nullable(form, 'copy'), headline: nullable(form, 'headline'), cta: nullable(form, 'cta'), offer: nullable(form, 'offer'), format: nullable(form, 'format'),
      landing_url: url(form, 'landing_url', 'The landing page'), notes: nullable(form, 'notes'),
      // The reading fields live on the record page; the short form that creates a record does not carry them and must not blank them.
      ...(form.has('angle_note') ? {
        angle_note: nullable(form, 'angle_note'), persona_note: nullable(form, 'persona_note'), visual_note: nullable(form, 'visual_note'),
        awareness: Number.isInteger(awareness) && awareness >= 1 && awareness <= 5 ? awareness : null,
      } : {}),
    }
    if (!row.advertiser && !row.copy && !row.headline && !row.source_url && !row.notes) throw new MarketingError('Give at least an advertiser, the copy, a headline, a source link or a note.')
    if (row.external_ad_id) {
      let same = db.from('mkt_research').select('id').eq('external_ad_id', row.external_ad_id).limit(1)
      same = row.platform ? same.eq('platform', row.platform) : same.is('platform', null)
      if (existing) same = same.neq('id', existing.id)
      const hit = (await must(same, 'duplicate check')) as { id: string }[]
      // Sent to the record that is already there, rather than refused with nowhere to go.
      if (hit.length) return { to: `/marketing/research/${hit[0].id}`, ok: 'That advertisement is already saved: this is the record. Nothing new was added.' }
    }
    if (existing) {
      await must(db.from('mkt_research').update(row).eq('id', existing.id).select('id'), 'research')
      await log(db, 'research.edited', { type: 'research', id: existing.id }, { kind })
      return { ok: 'Saved.' }
    }
    const created = (await must(db.from('mkt_research').insert({ ...row, source: 'manual' }).select('id').single(), 'research')) as { id: string }
    await log(db, 'research.saved', { type: 'research', id: created.id }, { kind, platform: row.platform })
    return { to: `/marketing/research/${created.id}`, ok: 'Saved. Add your analysis when you have read it properly.' }
  })
}

export async function saveAnalysis(form: FormData) {
  const researchId = id(form, 'id')
  await run(`/marketing/research/${researchId ?? ''}#analysis`, 'write', async ({ db }) => {
    const research = await researchOf(db, researchId)
    const analysis: Record<string, string> = {}
    // Anything not on this form (the rationale of a concept made from it) is carried over untouched.
    const known = new Set(ANALYSIS_FIELDS.map(([key]) => key))
    for (const [key, value] of Object.entries(research.analysis ?? {})) if (!known.has(key) && key !== 'by') analysis[key] = value
    for (const [key] of ANALYSIS_FIELDS) {
      const value = text(form, `a_${key}`)
      if (value) analysis[key] = value
    }
    // An analysis says who made it. This form is filled in by a person.
    if (ANALYSIS_FIELDS.some(([key]) => analysis[key])) analysis.by = 'person'
    const limitations = text(form, 'limitations') || 'How long an advertisement has run says nothing about whether it is profitable.'
    await must(db.from('mkt_research').update({ analysis, limitations }).eq('id', research.id).select('id'), 'analysis')
    await log(db, 'research.analysed', { type: 'research', id: research.id }, { fields: Object.keys(analysis).length })
    return { ok: 'Analysis saved.' }
  })
}

export async function setResearchStatus(form: FormData) {
  const researchId = id(form, 'id')
  await run(`/marketing/research/${researchId ?? ''}`, 'write', async ({ db }) => {
    const research = await researchOf(db, researchId)
    const status = text(form, 'status')
    if (!['unreviewed', 'reviewed', 'archived'].includes(status)) throw new MarketingError('That is not a status a person sets.')
    // "Used" is not chosen: it follows from a concept having been made from the record, and it is what an un-archived one goes back to.
    const next = status !== 'archived' && research.concept_id ? 'used' : status
    if (next === research.status) return
    await must(db.from('mkt_research').update({ status: next }).eq('id', research.id).select('id'), 'status')
    await log(db, 'research.status', { type: 'research', id: research.id }, { from: research.status, to: next })
    return { ok: `Marked ${next}.` }
  })
}

// ---------------------------------------------------------- research -> concept
export async function createConceptFromResearch(form: FormData) {
  const researchId = id(form, 'id')
  const back = text(form, 'back')
  await run(back.startsWith(`/marketing/research/${researchId}`) ? back : `/marketing/research/${researchId ?? ''}#concept`, 'write', async ({ db }) => {
    const research = await researchOf(db, researchId)
    if (research.concept_id) throw new MarketingError('A concept was already made from this record.')
    if (research.status === 'archived') throw new MarketingError('This record is archived. Restore it before working from it.')

    const awareness = Number(text(form, 'c_awareness'))
    const format = nullable(form, 'c_format')
    const draft: ConceptDraft = {
      angleId: id(form, 'c_angle') ?? '', title: text(form, 'c_title'), idea: text(form, 'c_idea'), visual: text(form, 'c_visual'), hook: text(form, 'c_hook'),
      awareness: Number.isInteger(awareness) && awareness >= 1 && awareness <= 5 ? awareness : null, format: format && FORMATS[format] ? format : null, rationale: text(form, 'c_rationale'),
    }
    if (!draft.angleId) throw new MarketingError('Choose the playbook and angle the concept belongs to.')
    if (!draft.title || !draft.idea || !draft.visual || !draft.hook) throw new MarketingError('A concept needs a title, an idea, a visual direction and a hook.')
    if (draft.rationale.length < 20) throw new MarketingError('Write the rationale: which insight from the source this uses, and how the concept is your own.')
    const copied = copiedFromSource(draft, research)
    if (copied.length) throw new MarketingError(`This is too close to the source advertisement: ${copied.join('; ')}. Use the insight, and write your own.`)

    const angle = (await must(db.from('mkt_angles').select('*').eq('id', draft.angleId).maybeSingle(), 'angle')) as unknown as Angle | null
    if (!angle || angle.archived) throw new MarketingError('That angle does not exist.')
    const playbook = (await must(db.from('mkt_playbooks').select('treatment_id').eq('id', angle.playbook_id).maybeSingle(), 'playbook')) as { treatment_id: string }
    const treatment = (await must(db.from('mkt_treatments').select('*').eq('id', playbook.treatment_id).maybeSingle(), 'treatment')) as unknown as Treatment

    // The optional experiment is checked before anything is written, so a wrong choice does not leave a concept behind.
    const ctId = id(form, 'c_client_treatment')
    const hypothesis = text(form, 'c_hypothesis')
    let ct: ClientTreatment | null = null
    if (ctId) {
      ct = (await must(db.from('mkt_client_treatments').select('*').eq('id', ctId).maybeSingle(), 'client treatment')) as unknown as ClientTreatment | null
      if (!ct || ct.playbook_id !== angle.playbook_id) throw new MarketingError(`That client does not have ${treatment.name}. Choose a client that does, or leave the experiment out.`)
      if (!hypothesis) throw new MarketingError('An experiment draft needs a hypothesis: what you expect, and why.')
    }

    const verdict = (await compareConceptDraft(db, angle, draft)).verdict

    // Numbered within its angle, as the seeded library is, so the creative name stays parseable.
    const links = await list<ConceptAngle>(db.from('mkt_concept_angles').select('*').eq('angle_id', angle.id), 'angle concepts')
    const linked = links.length ? await list<Pick<Concept, 'short_code'>>(db.from('mkt_concepts').select('short_code').in('id', links.map((l) => l.concept_id)), 'concepts') : []
    const prefixed = await list<Pick<Concept, 'short_code'>>(db.from('mkt_concepts').select('short_code').like('code', `${angle.code}-%`), 'concept codes')
    const short = nextShort('C', [...linked, ...prefixed].map((c) => c.short_code))

    const concept = (await must(db.from('mkt_concepts').insert({
      playbook_id: angle.playbook_id, code: `${angle.code}-${short}`, short_code: short, title: draft.title.slice(0, 200), idea: draft.idea, visual: draft.visual,
      formats: draft.format ? [draft.format] : [], awareness: draft.awareness ? [draft.awareness] : angle.awareness, requires: angle.requires,
      hypothesis: hypothesis || null, origin: 'research', review_state: 'needs_review',
    }).select().single(), 'concept')) as unknown as Concept
    await must(db.from('mkt_concept_angles').insert({ concept_id: concept.id, angle_id: angle.id, is_primary: true }), 'concept angle')
    await must(db.from('mkt_hooks').insert({
      concept_id: concept.id, short_code: 'H01', text: draft.hook, awareness: draft.awareness ? [draft.awareness] : angle.awareness, origin: 'research', review_state: 'needs_review',
    }), 'hook')
    await must(db.from('mkt_research').update({
      concept_id: concept.id, status: 'used', analysis: { ...(research.analysis ?? {}), concept_rationale: draft.rationale.slice(0, 2000) },
    }).eq('id', research.id).select('id'), 'research')

    let experimentId: string | null = null
    if (ct) {
      const experiment = (await must(db.from('mkt_experiments').insert({
        client_id: ct.client_id, client_treatment_id: ct.id, angle_id: angle.id, concept_id: concept.id, title: `Concept: ${draft.title}`.slice(0, 200),
        category: 'concept', design: 'observational', hypothesis, status: 'draft', playbook_version: ct.playbook_version,
      }).select('id').single(), 'experiment')) as { id: string }
      experimentId = experiment.id
      await log(db, 'experiment.drafted', { type: 'experiment', id: experiment.id, clientId: ct.client_id }, { from_research: research.id, concept_code: concept.code })
    }
    await log(db, 'research.concept_created', { type: 'research', id: research.id }, {
      source_research_id: research.id, concept_id: concept.id, concept_code: concept.code, diversity_verdict: verdict, experiment_id: experimentId, rationale: draft.rationale.slice(0, 500),
    })
    return {
      to: `/marketing/research/${research.id}#concept`,
      ok: `Concept ${concept.code} created. It is held for review and is not in any published playbook version yet.${experimentId ? ' An experiment draft was created with it.' : ''}`,
    }
  })
}

// ------------------------------------------------------------------- import
// Reading a file of research is one of the record imports: app/marketing/import (previewRecordImport,
// confirmRecordImport), planned by planResearchImport in lib/marketing/imports.ts. Its rollback stays here.
export async function rollbackResearchImport(form: FormData) {
  await run('/marketing/research#imports', 'write', async ({ db }) => {
    const importId = id(form, 'import_id')
    const row = importId ? ((await must(db.from('mkt_imports').select('id, kind, status').eq('id', importId).maybeSingle(), 'import')) as { id: string; kind: string; status: string } | null) : null
    if (!row || row.kind !== 'research') throw new MarketingError('That is not a research import.')
    if (row.status === 'rolled_back') return { ok: 'That import was already rolled back.' }
    await rollbackImport(db, row.id)
    return { ok: 'Import rolled back: the records it added are removed. Concepts made from them are kept.' }
  })
}
