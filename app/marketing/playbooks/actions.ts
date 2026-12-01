'use server'

import { CONTENT } from '@/lib/marketing/content'
import { integers, many, nullable, run, text } from '@/lib/marketing/actions'
import { MarketingError, applyContentGuards, enrichLibrary, list, log, must, nextShort, publishPlaybook, seedLibrary, type Db } from '@/lib/marketing/service'
import { FORMATS, type Angle, type Concept, type ConceptAngle, type Hook, type Playbook, type PlaybookItem, type Treatment } from '@/lib/marketing/types'
import { CTA_TYPES, FUNNEL_STAGES, OFFER_TYPES, PROOF_TYPES, STORY_TYPES, VISUAL_TREATMENTS } from '@/lib/marketing/taxonomy'

/**
 * The master library: treatments, their playbooks, and the angles, concepts
 * and hooks inside them.
 *
 * Everything here edits the WORKING state of a playbook. Clients do not stand
 * on the working state; they stand on a published version, and publishing is
 * its own deliberate act (publishVersion). So an edit here reaches no client
 * until someone publishes and that client accepts.
 *
 * Codes are identifiers that creative names are built from and imported ads
 * are matched by. They are assigned once, here, and never edited afterwards.
 */

const ITEM_KINDS = ['persona', 'motivation', 'objection', 'offer_template', 'visual_direction', 'format']
const TABLES = { angle: 'mkt_angles', concept: 'mkt_concepts', hook: 'mkt_hooks', item: 'mkt_playbook_items' } as const
type Kind = keyof typeof TABLES

const awareness = (form: FormData): number[] => [...new Set(integers(form, 'awareness').filter((n) => n >= 1 && n <= 5))].sort()
const kindOf = (form: FormData): Kind => {
  const kind = text(form, 'kind')
  if (!(kind in TABLES)) throw new MarketingError('Unknown kind of record.')
  return kind as Kind
}

async function one<T>(db: Db, table: string, id: string, what: string): Promise<T> {
  const row = (await must(db.from(table).select('*').eq('id', id).maybeSingle(), what)) as T | null
  if (!row) throw new MarketingError(`That ${what} does not exist.`)
  return row
}

async function treatmentOf(db: Db, playbookId: string): Promise<Treatment> {
  const playbook = await one<Playbook>(db, 'mkt_playbooks', playbookId, 'playbook')
  return one<Treatment>(db, 'mkt_treatments', playbook.treatment_id, 'treatment')
}

// ------------------------------------------------------------- the library
export async function loadLibrary() {
  await run('/marketing/playbooks', 'publish_master', async ({ db }) => {
    const added = await seedLibrary(db, CONTENT)
    // Restrictions only ever added, never lifted, and no copy touched: see applyContentGuards.
    const guarded = await applyContentGuards(db, CONTENT)
    const parts = Object.entries(added).filter(([, n]) => n > 0).map(([what, n]) => `${n} ${what}`)
    // The structured description of rows that were loaded before it existed; only ever into an empty field.
    const enriched = await enrichLibrary(db, CONTENT)
    const guards = (guarded.angles + guarded.concepts ? ` Added required verified facts to ${guarded.angles} existing angle(s) and ${guarded.concepts} concept(s).` : '')
      + (enriched.angles + enriched.concepts ? ` Attached the structured description to ${enriched.angles} existing angle(s) and the classification to ${enriched.concepts} concept(s); no wording was changed.` : '')
    return { ok: parts.length ? `Added ${parts.join(', ')}. Nothing that was already there was changed.${guards}` : `The library is up to date: nothing was missing, and no copy was changed.${guards}` }
  })
}

export async function createTreatment(form: FormData) {
  await run('/marketing/playbooks', 'write', async ({ db }) => {
    const code = text(form, 'code').toUpperCase()
    const name = text(form, 'name')
    if (!/^[A-Z0-9]{2,6}$/.test(code)) throw new MarketingError('The code is 2-6 capital letters or digits, for example INV. It goes into every creative name and cannot be changed later.')
    if (!name) throw new MarketingError('Give the treatment a name.')
    const kind = text(form, 'treatment_kind') === 'b2b' ? 'b2b' : 'treatment'
    const treatment = (await must(db.from('mkt_treatments').insert({ code, name, name_bg: nullable(form, 'name_bg'), kind }).select().single(), 'treatment')) as unknown as Treatment
    // A playbook with nothing in it is honest about being empty, and labelled a starter until someone says otherwise.
    const playbook = (await must(db.from('mkt_playbooks').insert({ treatment_id: treatment.id, title: `${name} playbook`, sections: {}, maturity: 'starter' }).select().single(), 'playbook')) as unknown as Playbook
    await log(db, 'treatment.created', { type: 'treatment', id: treatment.id }, { code, playbook_id: playbook.id })
    return { to: `/marketing/playbooks/${code}`, ok: 'Treatment added with an empty playbook.' }
  })
}

/** Finishes createTreatment if it stopped between its two writes. */
export async function createPlaybook(form: FormData) {
  const code = text(form, 'code')
  await run(`/marketing/playbooks/${code}`, 'write', async ({ db }) => {
    const treatment = (await must(db.from('mkt_treatments').select('*').eq('code', code).maybeSingle(), 'treatment')) as unknown as Treatment | null
    if (!treatment) throw new MarketingError('That treatment does not exist.')
    const { error } = await db.from('mkt_playbooks').insert({ treatment_id: treatment.id, title: `${treatment.name} playbook`, sections: {}, maturity: 'starter' })
    if (error && error.code !== '23505') throw new Error(`playbook: ${error.message}`)
    await log(db, 'playbook.created', { type: 'treatment', id: treatment.id }, { code })
  })
}

// ---------------------------------------------------------------- overview
export async function saveSections(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const playbook = await one<Playbook>(db, 'mkt_playbooks', text(form, 'playbook_id'), 'playbook')
    // Keys starting with "_" are sign-offs a person recorded on the review page. This form does not carry them, and must not drop them.
    const sections: Record<string, string> = Object.fromEntries(Object.entries(playbook.sections ?? {}).filter(([key]) => key.startsWith('_')))
    for (const key of many(form, 'key').filter((k) => !k.startsWith('_'))) {
      const body = text(form, `section_${key}`)
      if (body) sections[key] = body
    }
    const newKey = text(form, 'new_key').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
    const newBody = text(form, 'new_body')
    if (newKey || newBody) {
      if (!newKey) throw new MarketingError('Name the new section.')
      if (!newBody) throw new MarketingError('Write the new section before adding it.')
      if (sections[newKey]) throw new MarketingError('A section with that name already exists.')
      sections[newKey] = newBody
    }
    const title = text(form, 'title') || playbook.title
    if (JSON.stringify(sections) === JSON.stringify(playbook.sections) && title === playbook.title) return { ok: 'Nothing was changed.' }
    await must(db.from('mkt_playbooks').update({ sections, title, updated_at: new Date().toISOString() }).eq('id', playbook.id).select(), 'playbook')
    await log(db, 'playbook.sections_edited', { type: 'playbook', id: playbook.id }, { sections: Object.keys(sections) })
    return { ok: 'Saved to the working playbook. Clients see it when a version is published and they accept it.' }
  })
}

/** "Developed" is a claim that the playbook has had clinical and strategic review, so it is a master decision. */
export async function setMaturity(form: FormData) {
  await run(text(form, 'back'), 'publish_master', async ({ db }) => {
    const playbook = await one<Playbook>(db, 'mkt_playbooks', text(form, 'playbook_id'), 'playbook')
    const maturity = text(form, 'maturity') === 'developed' ? 'developed' : 'starter'
    if (maturity === playbook.maturity) return
    await must(db.from('mkt_playbooks').update({ maturity, updated_at: new Date().toISOString() }).eq('id', playbook.id).select(), 'playbook')
    await log(db, 'playbook.maturity_set', { type: 'playbook', id: playbook.id }, { maturity })
    return { ok: maturity === 'developed' ? 'Marked as developed.' : 'Marked as a starter playbook again.' }
  })
}

export async function publishVersion(form: FormData) {
  await run(text(form, 'back'), 'publish_master', async ({ db }) => {
    const note = text(form, 'note').slice(0, 500)
    if (!note) throw new MarketingError('Say what this version changes. Each client reads the note when deciding whether to accept it.')
    const version = await publishPlaybook(db, text(form, 'playbook_id'), note)
    return { ok: `Version ${version} published. No client was moved to it: each reviews the changes and accepts.` }
  })
}

// ------------------------------------------------------------------ angles
function angleFields(form: FormData) {
  const title = text(form, 'title')
  if (!title) throw new MarketingError('Give the angle a title.')
  const priority = Number(text(form, 'priority') || 100)
  return {
    title, motivation: text(form, 'motivation'), description: text(form, 'description'), example_hook: nullable(form, 'example_hook'),
    restrictions: nullable(form, 'restrictions'), awareness: awareness(form), requires: many(form, 'requires'),
    priority: Number.isInteger(priority) && priority >= 0 ? priority : 100,
  }
}

export async function addAngle(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db, can }) => {
    const playbookId = text(form, 'playbook_id')
    const treatment = await treatmentOf(db, playbookId)
    const fields = angleFields(form)
    const existing = await list<{ short_code: string }>(db.from('mkt_angles').select('short_code').eq('playbook_id', playbookId), 'angles')
    const short = nextShort('A', existing.map((a) => a.short_code))
    const code = `${treatment.code}-${short}`
    const row = (await must(db.from('mkt_angles').insert({
      // Written by the team rather than loaded as a starter; still held for review unless the author is someone who reviews.
      playbook_id: playbookId, code, short_code: short, ...fields, review_state: can('approve') ? 'reviewed' : 'needs_review',
    }).select().single(), 'angle')) as unknown as Angle
    await log(db, 'angle.created', { type: 'angle', id: row.id }, { code })
    return { to: `/marketing/playbooks/${treatment.code}?tab=angles#${code}`, ok: `Angle ${code} added.` }
  })
}

export async function saveAngle(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const angle = await one<Angle>(db, 'mkt_angles', text(form, 'id'), 'angle')
    await must(db.from('mkt_angles').update(angleFields(form)).eq('id', angle.id).select(), 'angle')
    await log(db, 'angle.edited', { type: 'angle', id: angle.id }, { code: angle.code })
    return { ok: `Angle ${angle.code} saved.` }
  })
}

// ---------------------------------------------------------------- concepts
export async function addConcept(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db, can }) => {
    const angle = await one<Angle>(db, 'mkt_angles', text(form, 'angle_id'), 'angle')
    const treatment = await treatmentOf(db, angle.playbook_id)
    const title = text(form, 'title')
    if (!title) throw new MarketingError('Give the concept a title.')
    const formats = many(form, 'formats').filter((f) => f in FORMATS)
    // The short code must be unique among everything this angle carries, because an imported ad is matched by angle + concept code.
    const [linked, coded] = await Promise.all([
      list<{ mkt_concepts: { short_code: string } | null }>(db.from('mkt_concept_angles').select('mkt_concepts(short_code)').eq('angle_id', angle.id), 'linked concepts'),
      list<{ short_code: string }>(db.from('mkt_concepts').select('short_code').like('code', `${angle.code}-%`), 'concepts'),
    ])
    const short = nextShort('C', [...linked.map((l) => l.mkt_concepts?.short_code ?? ''), ...coded.map((c) => c.short_code)])
    const code = `${angle.code}-${short}`
    const row = (await must(db.from('mkt_concepts').insert({
      playbook_id: angle.playbook_id, code, short_code: short, title, idea: text(form, 'idea'), visual: text(form, 'visual'), formats,
      awareness: angle.awareness, requires: angle.requires, origin: 'team', review_state: can('approve') ? 'reviewed' : 'needs_review',
    }).select().single(), 'concept')) as unknown as Concept
    await must(db.from('mkt_concept_angles').insert({ concept_id: row.id, angle_id: angle.id, is_primary: true }), 'concept angle')
    await log(db, 'concept.created', { type: 'concept', id: row.id }, { code })
    return { to: `/marketing/playbooks/${treatment.code}/concepts/${row.id}`, ok: `Concept ${code} added. Fill in the rest and add its hooks.` }
  })
}

export async function saveConcept(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const concept = await one<Concept>(db, 'mkt_concepts', text(form, 'id'), 'concept')
    const title = text(form, 'title')
    if (!title) throw new MarketingError('Give the concept a title.')
    await must(db.from('mkt_concepts').update({
      title, idea: text(form, 'idea'), visual: text(form, 'visual'), formats: many(form, 'formats').filter((f) => f in FORMATS),
      primary_text: nullable(form, 'primary_text'), headline: nullable(form, 'headline'), cta: nullable(form, 'cta'), restrictions: nullable(form, 'restrictions'),
      hypothesis: nullable(form, 'hypothesis'), landing: nullable(form, 'landing'), production: nullable(form, 'production'),
      personas: many(form, 'personas'), motivations: many(form, 'motivations'), objections: many(form, 'objections'),
      awareness: awareness(form), requires: many(form, 'requires'),
    }).eq('id', concept.id).select(), 'concept')
    await log(db, 'concept.edited', { type: 'concept', id: concept.id }, { code: concept.code })
    return { ok: 'Concept saved.' }
  })
}

/**
 * The creative-diversity classification of a concept, and the concept it
 * reworks if it is an iteration. Values outside the vocabularies are dropped,
 * not stored. Classifying a concept plans, selects and starts nothing.
 */
export async function saveClassification(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const concept = await one<Concept>(db, 'mkt_concepts', text(form, 'id'), 'concept')
    const pick = <T extends Record<string, string>>(vocabulary: T, value: string) => (value in vocabulary ? value : undefined)
    const funnel = many(form, 'funnel').filter((s) => s in FUNNEL_STAGES)
    const message = text(form, 'message').slice(0, 240)
    const taxonomy = Object.fromEntries(Object.entries({
      offer: pick(OFFER_TYPES, text(form, 'offer')), proof: pick(PROOF_TYPES, text(form, 'proof')), story: pick(STORY_TYPES, text(form, 'story')),
      visual: pick(VISUAL_TREATMENTS, text(form, 'visual')), cta: pick(CTA_TYPES, text(form, 'cta_type')),
      funnel: funnel.length ? funnel : undefined, message: message || undefined,
    }).filter(([, v]) => v !== undefined))
    let iteration_of: string | null = null
    const parentId = text(form, 'iteration_of')
    if (parentId) {
      if (parentId === concept.id) throw new MarketingError('A concept cannot be an iteration of itself.')
      const parent = await one<Concept>(db, 'mkt_concepts', parentId, 'concept')
      if (parent.playbook_id !== concept.playbook_id) throw new MarketingError('That concept belongs to another playbook.')
      // One level only: an iteration of an iteration is an iteration of the original.
      if (parent.iteration_of) throw new MarketingError(`${parent.code} is itself an iteration. Choose the concept it reworks.`)
      iteration_of = parent.id
    }
    await must(db.from('mkt_concepts').update({ taxonomy, iteration_of }).eq('id', concept.id).select('id'), 'concept')
    await log(db, 'concept.classified', { type: 'concept', id: concept.id }, { code: concept.code, iteration: Boolean(iteration_of) })
    return { ok: 'Classification saved.' }
  })
}

/** A concept may serve several angles. It is linked, never copied, so its evidence stays in one place. */
export async function linkAngle(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const concept = await one<Concept>(db, 'mkt_concepts', text(form, 'concept_id'), 'concept')
    const angle = await one<Angle>(db, 'mkt_angles', text(form, 'angle_id'), 'angle')
    if (angle.playbook_id !== concept.playbook_id) throw new MarketingError('That angle belongs to another playbook.')
    const { error } = await db.from('mkt_concept_angles').insert({ concept_id: concept.id, angle_id: angle.id, is_primary: false })
    if (error && error.code !== '23505') throw new Error(`concept angle: ${error.message}`)
    await log(db, 'concept.angle_linked', { type: 'concept', id: concept.id }, { code: concept.code, angle: angle.code })
    return { ok: `Also serves ${angle.code}.` }
  })
}

export async function unlinkAngle(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const conceptId = text(form, 'concept_id')
    const angleId = text(form, 'angle_id')
    const links = await list<ConceptAngle>(db.from('mkt_concept_angles').select('*').eq('concept_id', conceptId), 'concept angles')
    const link = links.find((l) => l.angle_id === angleId)
    if (!link) return
    if (link.is_primary) throw new MarketingError('That is the concept\'s primary angle. Make another angle primary first.')
    await must(db.from('mkt_concept_angles').delete().eq('concept_id', conceptId).eq('angle_id', angleId), 'concept angle')
    await log(db, 'concept.angle_unlinked', { type: 'concept', id: conceptId }, { angle_id: angleId })
    return { ok: 'Angle removed from this concept.' }
  })
}

export async function setPrimaryAngle(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const conceptId = text(form, 'concept_id')
    const angleId = text(form, 'angle_id')
    const links = await list<ConceptAngle>(db.from('mkt_concept_angles').select('*').eq('concept_id', conceptId), 'concept angles')
    if (!links.some((l) => l.angle_id === angleId)) throw new MarketingError('Link the angle to the concept first.')
    // One primary per concept is a database rule, so the old one is cleared before the new one is set.
    await must(db.from('mkt_concept_angles').update({ is_primary: false }).eq('concept_id', conceptId).eq('is_primary', true).select(), 'concept angle')
    await must(db.from('mkt_concept_angles').update({ is_primary: true }).eq('concept_id', conceptId).eq('angle_id', angleId).select(), 'concept angle')
    await log(db, 'concept.primary_angle_set', { type: 'concept', id: conceptId }, { angle_id: angleId })
    return { ok: 'Primary angle changed. The concept keeps its code.' }
  })
}

// ------------------------------------------------------------------- hooks
export async function addHook(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db, can }) => {
    const concept = await one<Concept>(db, 'mkt_concepts', text(form, 'concept_id'), 'concept')
    const body = text(form, 'text')
    if (!body) throw new MarketingError('Write the hook.')
    const existing = await list<{ short_code: string }>(db.from('mkt_hooks').select('short_code').eq('concept_id', concept.id), 'hooks')
    const short = nextShort('H', existing.map((h) => h.short_code))
    const levels = awareness(form)
    const row = (await must(db.from('mkt_hooks').insert({
      concept_id: concept.id, short_code: short, text: body, language: text(form, 'language') === 'en' ? 'en' : 'bg',
      awareness: levels.length ? levels : concept.awareness, origin: 'team', review_state: can('approve') ? 'reviewed' : 'needs_review',
    }).select().single(), 'hook')) as unknown as Hook
    await log(db, 'hook.created', { type: 'hook', id: row.id }, { code: `${concept.code}-${short}` })
    return { ok: `Hook ${short} added.` }
  })
}

export async function saveHook(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const hook = await one<Hook>(db, 'mkt_hooks', text(form, 'id'), 'hook')
    const body = text(form, 'text')
    if (!body) throw new MarketingError('A hook cannot be empty. Archive it instead.')
    await must(db.from('mkt_hooks').update({ text: body, awareness: awareness(form), language: text(form, 'language') === 'en' ? 'en' : 'bg' }).eq('id', hook.id).select(), 'hook')
    await log(db, 'hook.edited', { type: 'hook', id: hook.id }, { short_code: hook.short_code })
    return { ok: `Hook ${hook.short_code} saved.` }
  })
}

// ------------------------------------------------------- audience and offer
export async function addItem(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db, can }) => {
    const playbookId = text(form, 'playbook_id')
    const kind = text(form, 'item_kind')
    if (!ITEM_KINDS.includes(kind)) throw new MarketingError('Choose what kind of item this is.')
    const title = text(form, 'title')
    if (!title) throw new MarketingError('Give it a title.')
    // Concepts refer to an item by its code, so it is fixed at creation; derived from the title when none is given.
    const code = (text(form, 'code') || title).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
    if (!code) throw new MarketingError('Give it a code in Latin letters, for example busy_professional.')
    const row = (await must(db.from('mkt_playbook_items').insert({
      playbook_id: playbookId, kind, code, title, body: text(form, 'body'), review_state: can('approve') ? 'reviewed' : 'needs_review',
    }).select().single(), 'item')) as unknown as PlaybookItem
    await log(db, 'playbook_item.created', { type: 'item', id: row.id }, { kind, code })
    return { ok: 'Added.' }
  })
}

export async function saveItem(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const item = await one<PlaybookItem>(db, 'mkt_playbook_items', text(form, 'id'), 'item')
    const title = text(form, 'title')
    if (!title) throw new MarketingError('Give it a title.')
    await must(db.from('mkt_playbook_items').update({ title, body: text(form, 'body') }).eq('id', item.id).select(), 'item')
    await log(db, 'playbook_item.edited', { type: 'item', id: item.id }, { kind: item.kind, code: item.code })
    return { ok: 'Saved.' }
  })
}

// ----------------------------------------------------- review and archive
/**
 * "Reviewed" takes the starter label off a piece of content. That is a
 * judgement about the content, so it needs the permission to approve; the
 * same permission can put the label back.
 */
export async function setReviewState(form: FormData) {
  await run(text(form, 'back'), 'approve', async ({ db }) => {
    const kind = kindOf(form)
    const id = text(form, 'id')
    const state = text(form, 'state') === 'reviewed' ? 'reviewed' : 'needs_review'
    await must(db.from(TABLES[kind]).update({ review_state: state }).eq('id', id).select().single(), kind)
    await log(db, `${kind === 'item' ? 'playbook_item' : kind}.${state === 'reviewed' ? 'reviewed' : 'review_reopened'}`, { type: kind, id })
    return { ok: state === 'reviewed' ? 'Marked as reviewed.' : 'Marked as needing review.' }
  })
}

/** Archived, never deleted: briefs, ads and experiments may still point at it. */
export async function setArchived(form: FormData) {
  await run(text(form, 'back'), 'write', async ({ db }) => {
    const kind = kindOf(form)
    const id = text(form, 'id')
    const archived = text(form, 'archived') === '1'
    await must(db.from(TABLES[kind]).update({ archived }).eq('id', id).select().single(), kind)
    await log(db, `${kind === 'item' ? 'playbook_item' : kind}.${archived ? 'archived' : 'unarchived'}`, { type: kind, id })
    return { ok: archived ? 'Archived. It stays in published versions and on existing work.' : 'Restored.' }
  })
}
