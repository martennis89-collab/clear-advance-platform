'use server'

import { getMarketingContext } from '@/lib/marketing/access'
import { date, nullable, run, text } from '@/lib/marketing/actions'
import { diversity, type DiversitySubject } from '@/lib/marketing/brief'
import { parseCsv } from '@/lib/marketing/csv'
import { MarketingError, list, log, must, nextShort, rollbackImport, type Db } from '@/lib/marketing/service'
import { FORMATS, type Angle, type ClientTreatment, type Concept, type ConceptAngle, type Hook, type Research, type Treatment } from '@/lib/marketing/types'
import { ANALYSIS_FIELDS, RESEARCH_KINDS, copiedFromSource, planResearchImport, platformKey, webAddress, type ResearchPlan } from './fields'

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
const MAX_CSV = 900_000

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
export interface ConceptDraft { angleId: string; title: string; idea: string; visual: string; hook: string; awareness: number | null; format: string | null; rationale: string }

/** The proposed concept beside what the playbook already holds. Read-only; the page shows it before anything is saved. */
export async function compareConceptDraft(db: Db, angle: Angle, draft: ConceptDraft): Promise<ReturnType<typeof diversity>> {
  const concepts = await list<Concept>(db.from('mkt_concepts').select('*').eq('playbook_id', angle.playbook_id).eq('archived', false), 'concepts')
  const hooks = concepts.length ? await list<Hook>(db.from('mkt_hooks').select('*').in('concept_id', concepts.map((c) => c.id)).eq('archived', false).order('short_code'), 'hooks') : []
  const existing: DiversitySubject[] = concepts.map((c) => ({
    id: c.id, label: `${c.code} — ${c.title}`, message: c.idea, hook: hooks.find((h) => h.concept_id === c.id)?.text ?? null, visual: c.visual, awareness: c.awareness,
  }))
  return diversity({ label: draft.title, message: draft.idea, hook: draft.hook, visual: draft.visual, awareness: draft.awareness }, existing)
}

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
export interface ImportPreview {
  error?: string
  filename?: string
  csv?: string
  plan?: Pick<ResearchPlan, 'errors' | 'duplicatesInFile' | 'mapped' | 'unmapped' | 'total'> & { ok: number; alreadySaved: number }
  sample?: { line: number; advertiser: string | null; country: string | null; platform: string | null; externalId: string | null; headline: string | null; firstSeen: string | null }[]
}

/** Which of these rows are already on file, by (platform, external ad id). */
async function alreadySaved(db: Db, rows: ResearchPlan['rows']): Promise<Set<string>> {
  const ids = [...new Set(rows.map((r) => r.external_ad_id).filter((x): x is string => Boolean(x)))]
  const found = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const hits = await list<{ platform: string | null; external_ad_id: string }>(db.from('mkt_research').select('platform, external_ad_id').in('external_ad_id', ids.slice(i, i + 200)), 'saved research')
    for (const h of hits) found.add(`${h.platform ?? ''}|${h.external_ad_id}`)
  }
  return found
}

/**
 * Read an uploaded CSV and report what importing it would do. Saves nothing.
 * Returns its answer to the form that called it, which is why it is not shaped
 * like the other actions: there is no page to redirect to with a file in hand.
 */
export async function previewResearchImport(_previous: ImportPreview, form: FormData): Promise<ImportPreview> {
  const context = await getMarketingContext()
  if (typeof context === 'string' || !context.can('write')) return { error: 'Your role does not allow that.' }
  const file = form.get('file')
  if (!(file instanceof File) || !file.size) return { error: 'Choose a CSV file.' }
  if (file.size > MAX_CSV) return { error: 'The file is larger than 900 KB. Split it into smaller files.' }
  try {
    const csv = await file.text()
    const table = parseCsv(csv)
    if (table.length < 2) return { error: 'The file has a header row and nothing under it, or is not a CSV.' }
    const treatments = await list<Treatment>(context.db.from('mkt_treatments').select('*'), 'treatments')
    const plan = planResearchImport(table, treatments)
    if (!plan.mapped.length) return { error: `None of the column names were recognised. Columns found: ${plan.unmapped.slice(0, 12).join(', ')}.` }
    const saved = await alreadySaved(context.db, plan.rows)
    const fresh = plan.rows.filter((r) => !r.external_ad_id || !saved.has(`${r.platform ?? ''}|${r.external_ad_id}`))
    return {
      filename: file.name.slice(0, 200), csv,
      plan: { errors: plan.errors.slice(0, 100), duplicatesInFile: plan.duplicatesInFile, mapped: plan.mapped, unmapped: plan.unmapped, total: plan.total, ok: fresh.length, alreadySaved: plan.rows.length - fresh.length },
      sample: fresh.slice(0, 15).map((r) => ({ line: r.line, advertiser: r.advertiser, country: r.country, platform: r.platform, externalId: r.external_ad_id, headline: r.headline ?? r.copy?.slice(0, 80) ?? null, firstSeen: r.first_seen })),
    }
  } catch (err) {
    console.error('[marketing] research import preview failed', err instanceof Error ? err.message : err)
    return { error: 'The file could not be read.' }
  }
}

export async function confirmResearchImport(form: FormData) {
  await run('/marketing/research?import=1', 'write', async ({ db }) => {
    const csv = String(form.get('csv') ?? '')
    if (!csv || csv.length > MAX_CSV) throw new MarketingError('The preview has expired. Choose the file again.')
    const treatments = await list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments')
    // Planned again from the text itself: the preview was a picture of this, not an instruction.
    const plan = planResearchImport(parseCsv(csv), treatments)
    const saved = await alreadySaved(db, plan.rows)
    const fresh = plan.rows.filter((r) => !r.external_ad_id || !saved.has(`${r.platform ?? ''}|${r.external_ad_id}`))
    if (!fresh.length) throw new MarketingError('There is nothing new in this file to import.')
    const skipped = plan.rows.length - fresh.length + plan.duplicatesInFile

    const imported = (await must(db.from('mkt_imports').insert({
      kind: 'research', filename: text(form, 'filename').slice(0, 200) || null, rows_total: plan.total, rows_ok: fresh.length, rows_error: plan.errors.length,
      errors: [...plan.errors.slice(0, 200), ...(skipped ? [{ line: 0, message: `${skipped} row(s) skipped as already saved or repeated in the file` }] : [])],
    }).select('id').single(), 'import')) as { id: string }
    for (let i = 0; i < fresh.length; i += 200) {
      await must(db.from('mkt_research').insert(fresh.slice(i, i + 200).map(({ line: _line, ...row }) => ({ ...row, source: 'import', import_id: imported.id }))), 'research rows')
    }
    await log(db, 'research.imported', { type: 'import', id: imported.id }, { rows: fresh.length, errors: plan.errors.length, skipped })
    return {
      to: '/marketing/research',
      ok: `Imported ${fresh.length} record${fresh.length === 1 ? '' : 's'}.${skipped ? ` ${skipped} skipped as duplicates.` : ''}${plan.errors.length ? ` ${plan.errors.length} row${plan.errors.length === 1 ? '' : 's'} had errors and were left out.` : ''} The import can be rolled back below.`,
    }
  })
}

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
