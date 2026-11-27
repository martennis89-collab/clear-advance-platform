import type { SupabaseClient } from '@supabase/supabase-js'
import { buildBrief, productionPrompt, type BriefInput } from './brief'
import { requiredFacts } from './terminology'
import type { ImportPlan } from './csv'
import { creativeName, nextShort, parseCreativeName, shortOf } from './naming'
import { applicability, REQUIRE_LABELS } from './status'
import type { Angle, Asset, Brief, Client, ClientTreatment, Concept, ConceptAngle, Experiment, Hook, Override, Playbook, PlaybookItem, Settings, Treatment } from './types'

/**
 * The Marketing OS's writes that are more than one statement, or that a test
 * needs to call. Every function takes the caller's own Supabase client, so in
 * the application it runs as the signed-in member of staff under row level
 * security, and in the tests as whoever the test says.
 *
 * Several writes cannot be one transaction through the Supabase client. Each
 * function is therefore ordered so that stopping half-way leaves something a
 * person can see and finish, never something silently wrong, and each is safe
 * to run again.
 */

export type Db = SupabaseClient

export class MarketingError extends Error {}

// Deliberately loose: a narrow `select('a, b')` is typed by supabase-js as exactly those columns, and callers say what they treat the rows as.
type Result = PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>

export async function must<T = unknown>(query: Result, what: string): Promise<T> {
  const { data, error } = await query
  if (error) {
    if (error.code === '42501') throw new MarketingError('You do not have permission to do that.')
    if (error.code === '23514' && error.message?.startsWith('marketing:')) throw new MarketingError(error.message.replace(/^marketing:\s*/, '').replace(/^./, (c) => c.toUpperCase()))
    if (error.code === '23505') throw new MarketingError('That already exists.')
    throw new Error(`${what}: ${error.message ?? error.code ?? 'failed'}`)
  }
  return data as T
}

export async function list<T>(query: Result, what: string): Promise<T[]> {
  return (await must<T[] | null>(query, what)) ?? []
}

/** The audit trail. Codes and ids; never a patient, never a secret. */
export async function log(
  db: Db,
  action: string,
  entity: { type?: string; id?: string; clientId?: string | null } = {},
  detail: Record<string, unknown> = {},
  actorKind: 'user' | 'automation' | 'sync' | 'ai' = 'user',
): Promise<void> {
  const { error } = await db.from('mkt_activity').insert({
    action, actor_kind: actorKind, entity_type: entity.type ?? null, entity_id: entity.id ?? null, client_id: entity.clientId ?? null, detail,
  })
  // An audit row that cannot be written must not undo the work it describes, but it must be noticed.
  if (error) console.error('[marketing] activity not recorded', action, error.code)
}

export async function saveVersion(db: Db, entityType: string, entityId: string, version: number, snapshot: unknown, note?: string): Promise<void> {
  const { error } = await db.from('mkt_versions').insert({ entity_type: entityType, entity_id: entityId, version, snapshot, note: note ?? null })
  if (error?.code === '42501') throw new MarketingError('You do not have permission to do that.')
  if (error && error.code !== '23505') throw new Error(`version history: ${error.message}`)
}

export async function getSettings(db: Db): Promise<Settings> {
  const row = await must(db.from('mkt_settings').select('*').eq('id', true).maybeSingle(), 'settings')
  return row as unknown as Settings
}

// ------------------------------------------------------------- the library
export interface SeedHook { text: string; awareness?: number[] }
export interface SeedConcept {
  code: string; title: string; idea: string; visual: string; formats: string[]
  primary_text?: string; headline?: string; cta?: string; restrictions?: string; hypothesis?: string; landing?: string; production?: string
  personas?: string[]; motivations?: string[]; objections?: string[]; awareness?: number[]; requires?: string[]
  /** Other angles this concept also serves, by code. */
  also_angles?: string[]
  hooks: SeedHook[]
  /** Creative-diversity classification (lib/marketing/taxonomy.ts). */
  taxonomy?: Record<string, unknown>
}
export interface SeedAngle {
  code: string; title: string; motivation: string; description: string; example_hook?: string; restrictions?: string
  awareness: number[]; requires?: string[]; priority?: number
  /** True for angles the agency itself defined; starter angles are held for review. */
  reviewed?: boolean
  concepts: SeedConcept[]
  /** Structured description of the angle (AngleData in taxonomy.ts). */
  data?: Record<string, unknown>
}
export interface SeedItem { kind: PlaybookItem['kind']; code: string; title: string; body?: string; data?: Record<string, unknown>; reviewed?: boolean }
export interface SeedPlaybook {
  treatment: { code: string; name: string; name_bg?: string; kind?: 'treatment' | 'b2b'; sort?: number }
  title: string
  maturity: 'starter' | 'developed'
  sections: Record<string, string>
  items: SeedItem[]
  angles: SeedAngle[]
}
export interface SeedKnowledge {
  code: string; title: string; body: string; category: string; tags?: string[]; source?: string; source_url?: string
  evidence_class: string; confidence?: 'low' | 'medium' | 'high'; treatments?: string[]; markets?: string[]
  /** Only what the agency itself stated as its method is loaded as approved. */
  approved?: boolean
  /** Where it comes from; a key of PROVENANCE in taxonomy.ts. */
  provenance?: string
  related?: string[]
}
export interface SeedPrompt { code: string; title: string; purpose: string; body: string }
/** One observed advertisement or note, recognised by platform and external id. */
export interface SeedResearch {
  external_ad_id: string; platform: string; advertiser: string; country: string; treatment: string
  kind: 'competitor_ad' | 'website' | 'review_insight' | 'note'
  /** The day it was observed: stored as last seen. */
  observed: string
  /** The day the advertisement started, where the source records it: stored as first seen. */
  started?: string
  source_url?: string; angle_note: string; offer: string | null; cta?: string; notes?: string
  /** A key of FORMATS, only where the source makes the format certain. */
  format?: string
  /** What the creative was, in words. Never an image. */
  visual_note?: string
  /** Master angle codes it relates to. A cross-reference, not an endorsement. */
  angles: string[]
  evidence: string; verification: string; limitations: string
}
export interface SeedContent {
  playbooks: SeedPlaybook[]
  knowledge: SeedKnowledge[]
  prompts: SeedPrompt[]
  treatments?: SeedPlaybook['treatment'][]
  weeklyRhythm?: Settings['weekly_rhythm']
  research?: SeedResearch[]
}

/**
 * Load the master library. Adds what is missing and touches nothing that is
 * there: a row is recognised by its stable code, and an existing row - which
 * someone may have edited - is left exactly as it is. Safe to run after every
 * deploy.
 */
export async function seedLibrary(db: Db, content: SeedContent): Promise<Record<string, number>> {
  const added: Record<string, number> = { treatments: 0, playbooks: 0, items: 0, angles: 0, concepts: 0, hooks: 0, knowledge: 0, prompts: 0, research: 0 }
  // The structured columns arrive with migration 0040. Without it the library that was
  // there before still loads; nothing that needs the new columns is written half-way.
  const structured = await hasLibraryStructure(db)
  if (!structured && usesLibraryStructure(content)) {
    throw new MarketingError('This version of the library needs database migration 0040 (library structure), which has not been applied yet. Nothing was changed.')
  }

  const treatments = new Map((await list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments')).map((t) => [t.code, t]))
  for (const t of [...(content.treatments ?? []), ...content.playbooks.map((p) => p.treatment)]) {
    if (treatments.has(t.code)) continue
    const row = await must(db.from('mkt_treatments').insert({ code: t.code, name: t.name, name_bg: t.name_bg ?? null, kind: t.kind ?? 'treatment', sort: t.sort ?? 100 }).select().single(), 'treatment')
    treatments.set(t.code, row as unknown as Treatment)
    added.treatments++
  }

  for (const pb of content.playbooks) {
    const treatment = treatments.get(pb.treatment.code)!
    let playbook = (await must(db.from('mkt_playbooks').select('*').eq('treatment_id', treatment.id).maybeSingle(), 'playbook')) as unknown as Playbook | null
    if (!playbook) {
      playbook = (await must(db.from('mkt_playbooks').insert({ treatment_id: treatment.id, title: pb.title, sections: pb.sections, maturity: pb.maturity }).select().single(), 'playbook')) as unknown as Playbook
      added.playbooks++
    }

    const items = new Set((await list<PlaybookItem>(db.from('mkt_playbook_items').select('*').eq('playbook_id', playbook.id), 'items')).map((i) => `${i.kind}:${i.code}`))
    const newItems = pb.items.filter((i) => !items.has(`${i.kind}:${i.code}`))
    if (newItems.length) {
      await must(db.from('mkt_playbook_items').insert(newItems.map((i, n) => ({
        playbook_id: playbook!.id, kind: i.kind, code: i.code, title: i.title, body: i.body ?? '', data: i.data ?? {},
        review_state: i.reviewed ? 'reviewed' : 'needs_review', sort: 100 + n,
      }))), 'items')
      added.items += newItems.length
    }

    const angles = new Map((await list<Angle>(db.from('mkt_angles').select('*').eq('playbook_id', playbook.id), 'angles')).map((a) => [a.code, a]))
    for (const [n, a] of pb.angles.entries()) {
      if (angles.has(a.code)) continue
      const row = await must(db.from('mkt_angles').insert({
        playbook_id: playbook.id, code: a.code, short_code: shortOf(a.code), title: a.title, motivation: a.motivation, description: a.description,
        example_hook: a.example_hook ?? null, restrictions: a.restrictions ?? null, awareness: a.awareness, requires: a.requires ?? [],
        priority: a.priority ?? (n + 1) * 10, review_state: a.reviewed ? 'reviewed' : 'needs_review',
        ...(structured && a.data ? { data: a.data } : {}),
      }).select().single(), 'angle')
      angles.set(a.code, row as unknown as Angle)
      added.angles++
    }

    const concepts = new Set((await list<Concept>(db.from('mkt_concepts').select('code').eq('playbook_id', playbook.id), 'concepts')).map((c) => c.code))
    for (const a of pb.angles) {
      for (const c of a.concepts) {
        if (concepts.has(c.code)) continue
        const row = (await must(db.from('mkt_concepts').insert({
          playbook_id: playbook.id, code: c.code, short_code: shortOf(c.code), title: c.title, idea: c.idea, visual: c.visual, formats: c.formats,
          primary_text: c.primary_text ?? null, headline: c.headline ?? null, cta: c.cta ?? null, restrictions: c.restrictions ?? null,
          hypothesis: c.hypothesis ?? null, landing: c.landing ?? null, production: c.production ?? null,
          personas: c.personas ?? [], motivations: c.motivations ?? [], objections: c.objections ?? [],
          awareness: c.awareness ?? a.awareness, requires: [...new Set([...(a.requires ?? []), ...(c.requires ?? [])])], origin: 'starter',
          ...(structured && c.taxonomy ? { taxonomy: c.taxonomy } : {}),
        }).select().single(), 'concept')) as unknown as Concept
        const links = [{ concept_id: row.id, angle_id: angles.get(a.code)!.id, is_primary: true }]
        for (const other of c.also_angles ?? []) {
          const angle = angles.get(other)
          if (angle && other !== a.code) links.push({ concept_id: row.id, angle_id: angle.id, is_primary: false })
        }
        await must(db.from('mkt_concept_angles').insert(links), 'concept angles')
        if (c.hooks.length) {
          await must(db.from('mkt_hooks').insert(c.hooks.map((h, i) => ({
            concept_id: row.id, short_code: `H${String(i + 1).padStart(2, '0')}`, text: h.text, awareness: h.awareness ?? c.awareness ?? a.awareness, origin: 'starter',
          }))), 'hooks')
        }
        added.concepts++
        added.hooks += c.hooks.length
      }
    }
  }

  const knowledge = new Set((await list<{ code: string }>(db.from('mkt_knowledge').select('code'), 'knowledge')).map((k) => k.code))
  const newKnowledge = content.knowledge.filter((k) => !knowledge.has(k.code))
  if (newKnowledge.length) {
    await must(db.from('mkt_knowledge').insert(newKnowledge.map((k) => ({
      code: k.code, title: k.title, body: k.body, category: k.category, tags: k.tags ?? [], source: k.source ?? null, source_url: k.source_url ?? null,
      evidence_class: k.evidence_class, confidence: k.confidence ?? 'medium', treatments: k.treatments ?? [], markets: k.markets ?? [],
      status: k.approved ? 'approved' : 'draft',
      ...(structured ? { provenance: k.provenance ?? null, related: k.related ?? [] } : {}),
    }))), 'knowledge')
    added.knowledge = newKnowledge.length
  }

  const prompts = new Set((await list<{ code: string }>(db.from('mkt_prompts').select('code'), 'prompts')).map((p) => p.code))
  const newPrompts = content.prompts.filter((p) => !prompts.has(p.code))
  if (newPrompts.length) {
    await must(db.from('mkt_prompts').insert(newPrompts.map((p) => ({ code: p.code, title: p.title, purpose: p.purpose, body: p.body, status: 'draft' }))), 'prompts')
    added.prompts = newPrompts.length
  }

  // Observed advertising, recognised by platform and Library id. A record that is not on file is added.
  // One that is - loaded before, saved by hand or imported from the workbook - keeps everything it holds:
  // only fields that are still EMPTY on a record nobody has touched (loaded by this seeder, still
  // unreviewed) are filled, so a later, fuller transcription completes a record and never replaces one.
  if (content.research?.length) {
    const columns = (r: SeedResearch) => ({
      first_seen: r.started ?? null, cta: r.cta ?? null, offer: r.offer, format: r.format ?? null, visual_note: r.visual_note ?? null, notes: r.notes ?? null, angle_note: r.angle_note,
    })
    const provenance = (r: SeedResearch) => ({ related_angles: r.angles.join(', '), evidence_source: r.evidence, verification: r.verification, observed_on: r.observed })
    type OnFile = { id: string; platform: string | null; external_ad_id: string | null; status: string; source: string; analysis: Record<string, string> | null } & Record<string, unknown>
    const onFile = new Map((await list<OnFile>(db.from('mkt_research').select('*').in('external_ad_id', content.research.map((r) => r.external_ad_id)), 'research')).map((r) => [`${r.platform ?? ''}|${r.external_ad_id}`, r]))
    const fresh = content.research.filter((r) => !onFile.has(`${r.platform}|${r.external_ad_id}`))
    if (fresh.length) {
      await must(db.from('mkt_research').insert(fresh.map((r) => ({
        kind: r.kind, advertiser: r.advertiser, country: r.country, treatment_id: treatments.get(r.treatment)?.id ?? null, platform: r.platform,
        source_url: r.source_url ?? null, external_ad_id: r.external_ad_id, last_seen: r.observed, active: null,
        ...columns(r), limitations: r.limitations, status: 'unreviewed', source: 'import',
        // Provenance keys, kept apart from the analysis a person writes on the record's page (which carries them over untouched).
        analysis: provenance(r),
      }))), 'research')
      added.research = fresh.length
    }
    for (const r of content.research) {
      const row = onFile.get(`${r.platform}|${r.external_ad_id}`)
      // A person's record, or one a person has reviewed or analysed, is theirs.
      if (!row || row.source !== 'import' || row.status !== 'unreviewed' || row.analysis?.by) continue
      const fill = Object.fromEntries(Object.entries(columns(r)).filter(([key, value]) => value !== null && (row[key] === null || row[key] === '')))
      const marks = Object.fromEntries(Object.entries(provenance(r)).filter(([key]) => !row.analysis?.[key]))
      if (!Object.keys(fill).length && !Object.keys(marks).length) continue
      await must(db.from('mkt_research').update({ ...fill, ...(Object.keys(marks).length ? { analysis: { ...(row.analysis ?? {}), ...marks } } : {}) }).eq('id', row.id).select('id'), 'research')
      added.research_completed = (added.research_completed ?? 0) + 1
    }
  }

  if (content.weeklyRhythm?.length) {
    const settings = await getSettings(db)
    if (!settings.weekly_rhythm?.length) await must(db.from('mkt_settings').update({ weekly_rhythm: content.weeklyRhythm }).eq('id', true).select(), 'rhythm')
  }

  await log(db, 'library.seeded', {}, added)
  return added
}

/** Whether migration 0040 is applied: the columns the structured library is written to. */
export async function hasLibraryStructure(db: Db): Promise<boolean> {
  const [a, c, k] = await Promise.all([
    db.from('mkt_angles').select('data').limit(1),
    db.from('mkt_concepts').select('taxonomy, iteration_of').limit(1),
    db.from('mkt_knowledge').select('provenance').limit(1),
  ])
  return !a.error && !c.error && !k.error
}

const usesLibraryStructure = (content: SeedContent) =>
  content.knowledge.some((k) => k.provenance) || content.playbooks.some((pb) => pb.angles.some((a) => a.data || a.concepts.some((c) => c.taxonomy)))

/**
 * Attach the structured description to library rows that were loaded before it
 * existed: an angle's `data`, a concept's `taxonomy`.
 *
 * `seedLibrary` never touches an existing row, so the twelve Invisalign angles
 * and their concepts, loaded on release day, would otherwise stay undescribed.
 * This fills a field ONLY where it is still empty ({}), matched by code. It
 * never replaces a description someone wrote or edited, never touches copy,
 * review state, requirements or order, and changes nothing on a second run.
 * Client-made concepts are not master rows and are left alone.
 */
export async function enrichLibrary(db: Db, content: SeedContent): Promise<{ angles: number; concepts: number }> {
  const changed = { angles: 0, concepts: 0 }
  if (!(await hasLibraryStructure(db))) return changed
  const empty = (v: unknown) => !v || (typeof v === 'object' && Object.keys(v as object).length === 0)
  const wantAngles = new Map<string, Record<string, unknown>>()
  const wantConcepts = new Map<string, Record<string, unknown>>()
  for (const pb of content.playbooks) for (const a of pb.angles) {
    if (a.data) wantAngles.set(a.code, a.data)
    for (const c of a.concepts) if (c.taxonomy) wantConcepts.set(c.code, c.taxonomy)
  }
  if (wantAngles.size) {
    const rows = await list<{ id: string; code: string; data: unknown }>(db.from('mkt_angles').select('id, code, data').in('code', [...wantAngles.keys()]), 'angles')
    for (const row of rows.filter((r) => empty(r.data))) {
      await must(db.from('mkt_angles').update({ data: wantAngles.get(row.code)! }).eq('id', row.id).select('id'), 'angle')
      changed.angles++
    }
  }
  if (wantConcepts.size) {
    const rows = await list<{ id: string; code: string; taxonomy: unknown }>(db.from('mkt_concepts').select('id, code, taxonomy').in('code', [...wantConcepts.keys()]).is('client_id', null), 'concepts')
    for (const row of rows.filter((r) => empty(r.taxonomy))) {
      await must(db.from('mkt_concepts').update({ taxonomy: wantConcepts.get(row.code)! }).eq('id', row.id).select('id'), 'concept')
      changed.concepts++
    }
  }
  if (changed.angles + changed.concepts) await log(db, 'library.enriched', {}, changed)
  return changed
}

/**
 * Bring restrictions in the shipped library onto rows that already exist.
 * `seedLibrary` never touches an existing row, so a fact a concept was later
 * found to need ("the AI assistant is live") would otherwise never reach a
 * database seeded before it was written down.
 *
 * It only ADDS a `requires` key, matched by code. It never removes one, never
 * edits copy, and a row someone archived or rewrote keeps all of that. A
 * concept needs what its angle needs, as when it was first seeded. Safe to run
 * every time; the second run changes nothing.
 */
export async function applyContentGuards(db: Db, content: SeedContent): Promise<{ angles: number; concepts: number }> {
  const wanted = { angles: new Map<string, string[]>(), concepts: new Map<string, string[]>() }
  for (const pb of content.playbooks) for (const a of pb.angles) {
    if (a.requires?.length) wanted.angles.set(a.code, a.requires)
    for (const c of a.concepts) {
      const requires = [...new Set([...(a.requires ?? []), ...(c.requires ?? [])])]
      if (requires.length) wanted.concepts.set(c.code, requires)
    }
  }
  const changed = { angles: 0, concepts: 0 }
  const codes: string[] = []
  for (const [kind, table] of [['angles', 'mkt_angles'], ['concepts', 'mkt_concepts']] as const) {
    const want = wanted[kind]
    if (!want.size) continue
    const rows = await list<{ id: string; code: string; requires: string[] }>(db.from(table).select('id, code, requires').in('code', [...want.keys()]), table)
    for (const row of rows) {
      const missing = want.get(row.code)!.filter((r) => !(row.requires ?? []).includes(r))
      if (!missing.length) continue
      await must(db.from(table).update({ requires: [...(row.requires ?? []), ...missing] }).eq('id', row.id).select('id'), table)
      changed[kind]++
      codes.push(row.code)
    }
  }
  if (codes.length) await log(db, 'library.guards_applied', {}, { ...changed, codes: codes.slice(0, 100) })
  return changed
}

// --------------------------------------------------------------- playbooks
export interface PlaybookSnapshot {
  playbook: Pick<Playbook, 'title' | 'sections' | 'maturity'>
  items: PlaybookItem[]
  angles: Angle[]
  concepts: Concept[]
  conceptAngles: ConceptAngle[]
  hooks: Hook[]
}

export async function loadPlaybook(db: Db, playbookId: string): Promise<PlaybookSnapshot & { row: Playbook }> {
  const row = (await must(db.from('mkt_playbooks').select('*').eq('id', playbookId).maybeSingle(), 'playbook')) as unknown as Playbook | null
  if (!row) throw new MarketingError('That playbook does not exist.')
  const [items, angles, concepts] = await Promise.all([
    list<PlaybookItem>(db.from('mkt_playbook_items').select('*').eq('playbook_id', playbookId).order('sort'), 'items'),
    list<Angle>(db.from('mkt_angles').select('*').eq('playbook_id', playbookId).order('priority'), 'angles'),
    list<Concept>(db.from('mkt_concepts').select('*').eq('playbook_id', playbookId).order('code'), 'concepts'),
  ])
  const ids = concepts.map((c) => c.id)
  const [conceptAngles, hooks] = ids.length
    ? await Promise.all([
        list<ConceptAngle>(db.from('mkt_concept_angles').select('*').in('concept_id', ids), 'concept angles'),
        list<Hook>(db.from('mkt_hooks').select('*').in('concept_id', ids).order('short_code'), 'hooks'),
      ])
    : [[], []]
  return { row, playbook: { title: row.title, sections: row.sections, maturity: row.maturity }, items, angles, concepts, conceptAngles, hooks }
}

/**
 * Publish the playbook as it stands as the next version. The snapshot is the
 * whole master library for that treatment at that moment (client-made concepts
 * are left out: they are not master). Clients are NOT moved to it; each is
 * shown the difference and accepts it or does not.
 */
export async function publishPlaybook(db: Db, playbookId: string, note: string): Promise<number> {
  const current = await loadPlaybook(db, playbookId)
  const version = current.row.published_version + 1
  const master = current.concepts.filter((c) => !c.client_id)
  const masterIds = new Set(master.map((c) => c.id))
  const snapshot: PlaybookSnapshot = {
    playbook: current.playbook, items: current.items, angles: current.angles, concepts: master,
    conceptAngles: current.conceptAngles.filter((x) => masterIds.has(x.concept_id)), hooks: current.hooks.filter((h) => masterIds.has(h.concept_id)),
  }
  await saveVersion(db, 'playbook', playbookId, version, snapshot, note)
  await must(db.from('mkt_playbooks').update({ published_version: version, status: 'published', updated_at: new Date().toISOString() }).eq('id', playbookId).select(), 'publish')
  await log(db, 'playbook.published', { type: 'playbook', id: playbookId }, { version })
  return version
}

export interface PlaybookDiff {
  added: { type: string; code: string; title: string }[]
  removed: { type: string; code: string; title: string }[]
  changed: { type: string; code: string; title: string; fields: string[] }[]
}

/** What is different between two published versions, in terms a strategist reads. */
export function diffPlaybooks(from: PlaybookSnapshot | null, to: PlaybookSnapshot): PlaybookDiff {
  const out: PlaybookDiff = { added: [], removed: [], changed: [] }
  // Formats, personas, objections and the like are sets: the edit form saves them in
  // checkbox order, so a reordering alone must not show as a change a client has to read.
  const same = (v: unknown) => JSON.stringify(Array.isArray(v) && v.every((e) => typeof e !== 'object') ? [...v].map(String).sort() : v)
  const compare =<T extends { id: string }>(type: string, a: T[], b: T[], code: (x: T) => string, title: (x: T) => string, skip: string[]) => {
    const before = new Map(a.map((x) => [x.id, x]))
    const after = new Map(b.map((x) => [x.id, x]))
    for (const [id, x] of after) {
      const old = before.get(id)
      if (!old) { out.added.push({ type, code: code(x), title: title(x) }); continue }
      const fields = Object.keys(x).filter((k) => !skip.includes(k) && same((x as Record<string, unknown>)[k]) !== same((old as Record<string, unknown>)[k]))
      if (fields.length) out.changed.push({ type, code: code(x), title: title(x), fields })
    }
    for (const [id, x] of before) if (!after.has(id)) out.removed.push({ type, code: code(x), title: title(x) })
  }
  const skip = ['search', 'created_at', 'updated_at', 'created_by']
  compare('angle', from?.angles ?? [], to.angles, (x) => x.code, (x) => x.title, skip)
  compare('concept', from?.concepts ?? [], to.concepts, (x) => x.code, (x) => x.title, skip)
  const conceptCode = new Map(to.concepts.concat(from?.concepts ?? []).map((c) => [c.id, c.code]))
  compare('hook', from?.hooks ?? [], to.hooks, (x) => `${conceptCode.get(x.concept_id) ?? '?'}-${x.short_code}`, (x) => x.text, skip)
  compare('item', from?.items ?? [], to.items, (x) => `${x.kind}:${x.code}`, (x) => x.title, skip)
  if (from) {
    // Keys starting with "_" are sign-offs about the playbook (who read the Bulgarian, who reviewed it clinically), not its content.
    const keys = new Set([...Object.keys(from.playbook.sections), ...Object.keys(to.playbook.sections)].filter((k) => !k.startsWith('_')))
    const fields = [...keys].filter((k) => from.playbook.sections[k] !== to.playbook.sections[k])
    if (fields.length) out.changed.push({ type: 'playbook', code: 'sections', title: to.playbook.title, fields })
  }
  return out
}

export async function loadPlaybookVersion(db: Db, playbookId: string, version: number): Promise<PlaybookSnapshot | null> {
  if (version < 1) return null
  const row = await must(db.from('mkt_versions').select('snapshot').eq('entity_type', 'playbook').eq('entity_id', playbookId).eq('version', version).maybeSingle(), 'playbook version')
  return (row as { snapshot: PlaybookSnapshot } | null)?.snapshot ?? null
}

// ------------------------------------------------------------------ clients
const ONBOARDING_TASKS: [string, string, number][] = [
  ['Confirm the brand profile and tone with the clinic', 'onboarding', 3],
  ['Verify clinicians, qualifications and equipment', 'onboarding', 5],
  ['Verify pricing, financing and what the consultation includes', 'onboarding', 5],
  ['Review inherited angles and concepts: mark what does not apply, and why', 'playbook', 7],
  ['Collect existing creatives and campaigns for reconciliation', 'onboarding', 7],
  ['Draft the consultation offer', 'offer', 10],
  ['Plan the first campaign and choose the initial concepts', 'launch', 14],
]

const addDays = (iso: string, days: number): string => new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10)

/**
 * Give a client a treatment: a row that points at the playbook and pins its
 * current published version. Nothing is copied. An unpublished playbook is
 * published first, because a client must stand on a version that exists.
 */
export async function assignTreatment(db: Db, clientId: string, treatmentId: string, today: string, options: { tasks?: boolean } = {}): Promise<ClientTreatment> {
  const existing = (await must(db.from('mkt_client_treatments').select('*').eq('client_id', clientId).eq('treatment_id', treatmentId).maybeSingle(), 'client treatment')) as unknown as ClientTreatment | null
  if (existing) return existing
  const playbook = (await must(db.from('mkt_playbooks').select('*').eq('treatment_id', treatmentId).maybeSingle(), 'playbook')) as unknown as Playbook | null
  let version = playbook?.published_version ?? 0
  if (playbook && version === 0) {
    try {
      version = await publishPlaybook(db, playbook.id, 'First published version')
    } catch (error) {
      // Publishing is a master change. Someone who may not make it is told what has to happen first, not just "no".
      if (error instanceof MarketingError) throw new MarketingError('This playbook has not been published yet. A director or the agency owner must publish it before a client can be given this treatment.')
      throw error
    }
  }
  const row = (await must(db.from('mkt_client_treatments').insert({
    client_id: clientId, treatment_id: treatmentId, playbook_id: playbook?.id ?? null, playbook_version: version,
  }).select().single(), 'client treatment')) as unknown as ClientTreatment
  await log(db, 'client.treatment_assigned', { type: 'client_treatment', id: row.id, clientId }, { playbook_version: version })

  if (options.tasks !== false) {
    const rows = ONBOARDING_TASKS.map(([title, category, days]) => ({
      client_id: clientId, title, category, due_date: addDays(today, days), entity_type: 'client_treatment', entity_id: row.id,
      dedupe_key: `onboard:${row.id}:${title.slice(0, 40)}`,
    }))
    // Each task is inserted on its own so that one that already exists does not lose the rest.
    for (const task of rows) {
      const { error } = await db.from('mkt_tasks').insert(task)
      if (error && error.code !== '23505') throw new Error(`onboarding task: ${error.message}`)
    }
  }
  return row
}

/** The concept wording a client may keep from an older version when it accepts a newer one. */
export const KEEPABLE_FIELDS = ['idea', 'primary_text', 'headline', 'visual', 'cta'] as const

/**
 * Move a client treatment to the playbook's latest published version. Briefs and experiments keep the version they recorded.
 *
 * `keepConceptIds` keeps this client's CURRENT wording for those concepts: the
 * previous master text of each changed field is written into the client's
 * override for that concept, so the client goes on reading what it read before
 * while everything else moves on. Nothing is invented: the text is the older
 * published version's. Wording the client already overrode is left as it is,
 * and a concept that was added or removed has no older wording to keep.
 */
export async function acceptPlaybookUpdate(db: Db, clientTreatmentId: string, options: { keepConceptIds?: string[] } = {}): Promise<number> {
  const ct = (await must(db.from('mkt_client_treatments').select('*').eq('id', clientTreatmentId).maybeSingle(), 'client treatment')) as unknown as ClientTreatment | null
  if (!ct?.playbook_id) throw new MarketingError('This treatment has no playbook.')
  const playbook = (await must(db.from('mkt_playbooks').select('published_version').eq('id', ct.playbook_id).maybeSingle(), 'playbook')) as unknown as { published_version: number }
  if (playbook.published_version === ct.playbook_version) return ct.playbook_version

  const keep = [...new Set(options.keepConceptIds ?? [])]
  const kept: string[] = []
  if (keep.length) {
    const [before, after] = await Promise.all([loadPlaybookVersion(db, ct.playbook_id, ct.playbook_version), loadPlaybookVersion(db, ct.playbook_id, playbook.published_version)])
    if (!before || !after) throw new MarketingError('The older wording cannot be kept: a version snapshot is missing. Accept the update without keeping wording, or keep the client on its version.')
    const overrides = await list<Override>(db.from('mkt_client_overrides').select('*').eq('client_treatment_id', ct.id).eq('entity_type', 'concept').in('entity_id', keep), 'overrides')
    for (const id of keep) {
      const old = before.concepts.find((c) => c.id === id)
      const now = after.concepts.find((c) => c.id === id)
      if (!old || !now) continue
      const existing = overrides.find((o) => o.entity_id === id)
      const fields: Record<string, string> = { ...(existing?.fields ?? {}) }
      let changed = false
      for (const key of KEEPABLE_FIELDS) {
        const was = (old as unknown as Record<string, string | null>)[key] ?? ''
        const is = (now as unknown as Record<string, string | null>)[key] ?? ''
        // The client's own wording wins and is not touched. An empty older field has nothing to keep: an override cannot say "show nothing".
        if (was === is || fields[key] || !was) continue
        fields[key] = was
        changed = true
      }
      if (!changed) continue
      fields._kept_from_version = String(ct.playbook_version)
      if (existing) await must(db.from('mkt_client_overrides').update({ fields, updated_at: new Date().toISOString() }).eq('id', existing.id).select('id'), 'override')
      else await must(db.from('mkt_client_overrides').insert({ client_treatment_id: ct.id, entity_type: 'concept', entity_id: id, fields }).select('id'), 'override')
      kept.push(now.code)
    }
  }

  await must(db.from('mkt_client_treatments').update({ playbook_version: playbook.published_version }).eq('id', ct.id).select(), 'update')
  await log(db, 'client.playbook_update_accepted', { type: 'client_treatment', id: ct.id, clientId: ct.client_id }, { from: ct.playbook_version, to: playbook.published_version, kept_wording: kept })
  return playbook.published_version
}

// ------------------------------------------------------------------ briefs
export interface NewBrief {
  clientId: string
  clientTreatmentId: string
  conceptId: string
  angleId: string | null
  hookId: string | null
  hookText?: string
  offerId: string | null
  personaCode?: string | null
  motivationCode?: string | null
  objectionCode?: string | null
  awareness: number | null
  format: string
  cta: string
  visualDirection: string
  objective: string
  /** The person says they know the concept is held for this client and writes the brief anyway. Honoured only with `canApprove`. */
  acknowledgeHeld?: boolean
  /** Whether the caller holds the 'approve' permission. Passed in by the action, which knows the person. */
  canApprove?: boolean
}

/**
 * Why a concept may not be relied on for a client yet, or null. A concept that
 * needs a fact the clinic has not verified (financing terms, a live service)
 * is held; one a person ruled out is held with their reason. The angle's own
 * restrictions count as the concept's: a team-made concept under an angle that
 * needs a fact needs it too.
 */
export async function conceptHold(db: Db, ct: Pick<ClientTreatment, 'id'>, client: Pick<Client, 'verified_facts'>, concept: Pick<Concept, 'id' | 'requires'>, angle: Pick<Angle, 'requires'> | null, wording: (string | null | undefined)[] = []): Promise<string | null> {
  const override = (await must(db.from('mkt_client_overrides').select('applicability, applicability_reason').eq('client_treatment_id', ct.id).eq('entity_type', 'concept').eq('entity_id', concept.id).maybeSingle(), 'override')) as Pick<Override, 'applicability' | 'applicability_reason'> | null
  // What the stored record requires, plus what the wording actually going into this brief implies:
  // a hook someone typed, or a client's own override, is held to the same rule as the library's copy.
  const requires = [...new Set([...(concept.requires ?? []), ...(angle?.requires ?? []), ...requiredFacts(...wording)])]
  const a = applicability({ requires }, client, override)
  if (a.status === 'applicable') return null
  if (a.status === 'not_applicable') return `marked not applicable for this client${a.reason ? ` (${a.reason})` : ''}`
  if (a.decidedBy === 'person') return `held for review for this client${a.reason ? ` (${a.reason})` : ''}`
  const missing = requires.filter((f) => !client.verified_facts.includes(f))
  return `needs verified ${missing.map((m) => REQUIRE_LABELS[m] ?? m).join(', ')}`
}

/** Whether a brief that was written while its concept was held may be approved now: null when it may, the reason when not. */
export async function briefHold(db: Db, brief: Pick<Brief, 'content' | 'client_id' | 'client_treatment_id' | 'concept_id' | 'angle_id'>): Promise<string | null> {
  if (brief.content?.held !== 'yes') return null
  if (!brief.client_treatment_id || !brief.concept_id) return 'the concept or treatment it was written for is gone'
  const [client, concept, angle] = await Promise.all([
    must(db.from('mkt_clients').select('verified_facts').eq('id', brief.client_id).maybeSingle(), 'client') as unknown as Promise<Pick<Client, 'verified_facts'> | null>,
    must(db.from('mkt_concepts').select('id, requires').eq('id', brief.concept_id).maybeSingle(), 'concept') as unknown as Promise<Pick<Concept, 'id' | 'requires'> | null>,
    brief.angle_id ? (must(db.from('mkt_angles').select('requires').eq('id', brief.angle_id).maybeSingle(), 'angle') as unknown as Promise<Pick<Angle, 'requires'> | null>) : Promise.resolve(null),
  ])
  if (!client || !concept) return 'the concept it was written for is gone'
  return conceptHold(db, { id: brief.client_treatment_id }, client, concept, angle, [brief.content?.hook, brief.content?.copy, brief.content?.core_message])
}

export async function createBrief(db: Db, input: NewBrief): Promise<Brief> {
  const [client, ct, concept, settings] = await Promise.all([
    must(db.from('mkt_clients').select('*').eq('id', input.clientId).maybeSingle(), 'client') as unknown as Promise<Client | null>,
    must(db.from('mkt_client_treatments').select('*').eq('id', input.clientTreatmentId).maybeSingle(), 'client treatment') as unknown as Promise<ClientTreatment | null>,
    must(db.from('mkt_concepts').select('*').eq('id', input.conceptId).maybeSingle(), 'concept') as unknown as Promise<Concept | null>,
    getSettings(db),
  ])
  if (!client || !ct || !concept || ct.client_id !== client.id) throw new MarketingError('Choose a client, a treatment and a concept.')
  // A concept one client's work produced is that client's only, and a brief is named after the treatment its concept belongs to.
  if (concept.client_id && concept.client_id !== client.id) throw new MarketingError('That concept belongs to another client.')
  if (ct.playbook_id && concept.playbook_id !== ct.playbook_id) throw new MarketingError('That concept is not part of this treatment\'s playbook.')
  const treatment = (await must(db.from('mkt_treatments').select('*').eq('id', ct.treatment_id).maybeSingle(), 'treatment')) as unknown as Treatment
  const one = async <T,>(table: string, id: string | null): Promise<T | null> => (id ? ((await must(db.from(table).select('*').eq('id', id).maybeSingle(), table)) as unknown as T | null) : null)
  const [angle, hook, offer] = await Promise.all([one<Angle>('mkt_angles', input.angleId), one<Hook>('mkt_hooks', input.hookId), one<BriefInput['offer'] & { id: string; client_id: string; status: string }>('mkt_offers', input.offerId)])
  if (offer && offer.client_id !== client.id) throw new MarketingError('That offer belongs to another client.')
  if (hook && hook.concept_id !== concept.id) throw new MarketingError('That hook belongs to another concept.')
  const items = ct.playbook_id ? await list<PlaybookItem>(db.from('mkt_playbook_items').select('*').eq('playbook_id', ct.playbook_id), 'items') : []
  const item = (kind: string, code?: string | null) => items.find((i) => i.kind === kind && i.code === code) ?? null
  const override = (await must(db.from('mkt_client_overrides').select('fields').eq('client_treatment_id', ct.id).eq('entity_type', 'concept').eq('entity_id', concept.id).maybeSingle(), 'override')) as { fields: Record<string, string> } | null
  const prompt = (await must(db.from('mkt_prompts').select('body, version, status').eq('code', 'production_standard').maybeSingle(), 'prompt')) as { body: string; version: number; status: string } | null

  // A held concept is preserved and can still be written up, but only by someone who may approve, who says they know, and the brief carries it.
  const hold = await conceptHold(db, ct, client, concept, angle, [
    concept.primary_text, concept.headline, concept.cta, hook?.text, input.hookText, input.cta, ...Object.values(override?.fields ?? {}),
  ])
  if (hold && !(input.acknowledgeHeld && input.canApprove)) {
    throw new MarketingError(`${concept.code} is held for ${client.name}: ${hold}. ${input.canApprove ? 'Tick "I understand it is held" to write the brief anyway; it cannot be approved until this is settled.' : 'Verify the fact on the client\'s Profile tab, or ask someone who may approve to decide.'}`)
  }

  const content = buildBrief({
    client, treatmentName: treatment.name, angle, concept, hook, hookText: input.hookText, offer,
    persona: item('persona', input.personaCode), motivation: item('motivation', input.motivationCode), objection: item('objection', input.objectionCode),
    awareness: input.awareness, format: input.format, cta: input.cta, visualDirection: input.visualDirection, objective: input.objective,
    overrides: override?.fields,
  })
  if (hold) {
    content.held = 'yes'
    content.prohibited_claims = [`HELD: ${hold}. Not to be produced or published until this is settled.`, content.prohibited_claims].filter(Boolean).join('\n')
  }
  // Only an approved production prompt replaces the built-in standard.
  const standard = prompt?.status === 'approved' ? prompt.body : undefined

  const existing = await list<{ code: string }>(db.from('mkt_briefs').select('code').eq('client_id', client.id).eq('concept_id', concept.id), 'briefs')
  const base = { agency: settings.agency_code, client: client.code, treatment: treatment.code, angle: angle?.short_code, concept: concept.short_code, hook: hook?.short_code, format: input.format }
  let version = 1
  while (existing.some((b) => b.code === creativeName({ ...base, version }))) version++
  const code = creativeName({ ...base, version })

  const row = (await must(db.from('mkt_briefs').insert({
    client_id: client.id, client_treatment_id: ct.id, angle_id: angle?.id ?? null, concept_id: concept.id, hook_id: hook?.id ?? null, offer_id: offer?.id ?? null,
    code, title: `${concept.title} — ${content.format}`, format: input.format, content, prompt: productionPrompt(content, input.format, standard),
    prompt_code: standard ? 'production_standard' : null, prompt_version: standard ? prompt!.version : null,
    playbook_version: ct.playbook_version, offer_version: offer?.version ?? null,
  }).select().single(), 'brief')) as unknown as Brief
  await saveVersion(db, 'brief', row.id, 1, { content: row.content, prompt: row.prompt })
  await log(db, 'brief.created', { type: 'brief', id: row.id, clientId: client.id }, { code, ...(hold ? { held: true } : {}) })
  return row
}

/** An edit to a brief is a new version, and an approved brief that is edited is a draft again. */
export async function editBrief(db: Db, briefId: string, content: Record<string, string>, regeneratePrompt: boolean, prompt?: string): Promise<Brief> {
  const brief = (await must(db.from('mkt_briefs').select('*').eq('id', briefId).maybeSingle(), 'brief')) as unknown as Brief | null
  if (!brief) throw new MarketingError('That brief does not exist.')
  // A brief written against the approved production standard is regenerated
  // against the approved standard as it is now, and records which version.
  let standard: { body: string; version: number } | null = null
  if (regeneratePrompt && brief.prompt_code === 'production_standard') {
    const row = (await must(db.from('mkt_prompts').select('body, version, status').eq('code', 'production_standard').maybeSingle(), 'prompt')) as { body: string; version: number; status: string } | null
    if (row?.status === 'approved') standard = row
  }
  const nextPrompt = regeneratePrompt ? productionPrompt(content, brief.format, standard?.body) : (prompt ?? brief.prompt)
  if (JSON.stringify(content) === JSON.stringify(brief.content) && nextPrompt === brief.prompt) return brief
  const version = brief.version + 1
  const row = (await must(db.from('mkt_briefs').update({
    content, prompt: nextPrompt, version,
    ...(regeneratePrompt ? { prompt_code: standard ? 'production_standard' : null, prompt_version: standard?.version ?? null } : {}),
    status: brief.status === 'approved' || brief.status === 'in_review' ? 'draft' : brief.status, approved_by: null, updated_at: new Date().toISOString(),
  }).eq('id', briefId).select().single(), 'brief')) as unknown as Brief
  await saveVersion(db, 'brief', briefId, version, { content, prompt: nextPrompt })
  await log(db, 'brief.edited', { type: 'brief', id: briefId, clientId: brief.client_id }, { version })
  return row
}

// ------------------------------------------------------------------ assets
export interface NewAsset {
  clientId: string | null; briefId?: string | null; title: string; kind: string; format?: string | null
  storagePath?: string | null; externalUrl?: string | null; mime?: string | null; bytes?: number | null
  width?: number | null; height?: number | null; durationS?: number | null; sha256?: string | null
  source: Asset['source']; provider?: string | null; model?: string | null; externalJobId?: string | null; prompt?: string | null
  rights?: string | null; rightsConfirmed?: boolean; containsPatient?: boolean; patientConsentRef?: string | null
  conceptId?: string | null; angleId?: string | null; hookId?: string | null; treatmentId?: string | null; tags?: string[]
  /** A new version of this asset: the code is kept and the version counted up. */
  parentId?: string | null
}

/**
 * Record a file. Linked to a brief, it inherits the brief's concept, angle,
 * hook and name, so nobody tags it by hand. The same bytes already on file
 * for the same client are reported instead of stored twice.
 */
export async function recordAsset(db: Db, input: NewAsset): Promise<{ asset: Asset; duplicateOf: Asset | null }> {
  if (!input.storagePath && !input.externalUrl) throw new MarketingError('Upload a file or give a link to it.')
  if (input.sha256) {
    // Asked of this client's files only: the same bytes at five other clients must not hide the copy that matters.
    const mine = db.from('mkt_assets').select('*').eq('sha256', input.sha256)
    const same = await list<Asset>(input.clientId ? mine.eq('client_id', input.clientId) : mine.is('client_id', null), 'duplicate check')
    const hit = same.find((a) => a.status !== 'archived')
    if (hit) return { asset: hit, duplicateOf: hit }
  }
  const brief = input.briefId ? ((await must(db.from('mkt_briefs').select('*').eq('id', input.briefId).maybeSingle(), 'brief')) as unknown as Brief | null) : null
  const parent = input.parentId ? ((await must(db.from('mkt_assets').select('*').eq('id', input.parentId).maybeSingle(), 'asset')) as unknown as Asset | null) : null
  let version = 1
  let code: string | null = parent?.code ?? null
  if (parent) version = parent.version + 1
  if (brief && !parent) {
    const siblings = await list<{ id: string }>(db.from('mkt_assets').select('id').eq('brief_id', brief.id), 'siblings')
    version = siblings.length + 1
  }
  if (brief) {
    const parsed = parseCreativeName(brief.code)
    code = parsed ? creativeName({ ...parsed, version }) : `${brief.code}_${version}`
  } else if (parent?.code) {
    const parsed = parseCreativeName(parent.code)
    code = parsed ? creativeName({ ...parsed, version }) : parent.code
  }
  const asset = (await must(db.from('mkt_assets').insert({
    client_id: input.clientId, brief_id: brief?.id ?? parent?.brief_id ?? null,
    concept_id: input.conceptId ?? brief?.concept_id ?? parent?.concept_id ?? null,
    angle_id: input.angleId ?? brief?.angle_id ?? parent?.angle_id ?? null,
    hook_id: input.hookId ?? brief?.hook_id ?? parent?.hook_id ?? null,
    treatment_id: input.treatmentId ?? parent?.treatment_id ?? null,
    kind: input.kind, code, title: input.title, format: input.format ?? brief?.format ?? parent?.format ?? null,
    storage_path: input.storagePath ?? null, external_url: input.externalUrl ?? null, mime: input.mime ?? null, bytes: input.bytes ?? null,
    width: input.width ?? null, height: input.height ?? null, duration_s: input.durationS ?? null, sha256: input.sha256 ?? null,
    source: input.source, provider: input.provider ?? null, model: input.model ?? null, external_job_id: input.externalJobId ?? null,
    prompt: input.prompt ?? brief?.prompt ?? null, rights: input.rights ?? null, rights_confirmed: Boolean(input.rightsConfirmed),
    contains_patient: Boolean(input.containsPatient), patient_consent_ref: input.patientConsentRef ?? null,
    version, parent_id: parent?.id ?? null, tags: input.tags ?? [],
  }).select().single(), 'asset')) as unknown as Asset
  await log(db, 'asset.recorded', { type: 'asset', id: asset.id, clientId: asset.client_id }, { code, source: input.source, version })
  return { asset, duplicateOf: null }
}

// ------------------------------------------------------------ performance
export interface ImportResult {
  importId: string; campaignsCreated: number; adsCreated: number; rows: number; errors: number
  /** Figures written: new days, replaced days, and days re-sent with the same figures. */
  inserted: number; updated: number; unchanged: number
  /** The same file was already imported for this client: nothing was written and this is that import's id. */
  duplicateOf: string | null
}

/**
 * What a plan says, as one hash: the rows sorted, each with its keys sorted
 * and without its line number, so the same export read twice - or with its
 * rows in another order - is the same file.
 */
export async function planHash(plan: ImportPlan): Promise<string> {
  const rows = plan.rows.map(({ line: _line, ...row }) => JSON.stringify(row, Object.keys(row).sort())).sort()
  const bytes = new TextEncoder().encode(JSON.stringify(rows))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function findDuplicate(db: Db, clientId: string, hash: string): Promise<string | null> {
  const [hit] = await list<{ id: string }>(db.from('mkt_imports').select('id').eq('client_id', clientId).eq('kind', 'performance').eq('content_hash', hash).in('status', ['applying', 'done']).order('created_at').limit(1), 'duplicate import')
  return hit?.id ?? null
}

/** Insert a record the file names; when another import made the same one a moment ago, use that one. */
async function insertOrFind<T>(db: Db, table: string, row: Record<string, unknown>, columns: string, again: () => Result): Promise<{ row: T; created: boolean }> {
  const { data, error } = await db.from(table).insert(row).select(columns).single()
  if (!error) return { row: data as T, created: true }
  if ((error as { code?: string }).code === '23505') {
    const found = (await must(again(), table)) as T | null
    if (found) return { row: found, created: false }
  }
  return { row: (await must(Promise.resolve({ data, error: error as { message?: string; code?: string } }), table)) as T, created: true }
}

/**
 * Apply a previewed performance import. Campaigns and ads the file names and
 * we do not know are created as imported records, so nothing is dropped and
 * nothing is assigned to an existing campaign by guesswork; an ad whose name
 * follows our naming convention is linked to its concept, hook and angle. A
 * campaign that the file shows running is recorded as running at the platform
 * (origin 'external'), never as approved here.
 *
 * The same file for the same client is recognised and written once. The
 * figures themselves are written by one database function, in one transaction
 * and under a per-client lock, which keeps every figure it replaced so that
 * rolling the import back restores it. If that write fails nothing of it
 * stays, the import is recorded as failed with the reason, and the campaigns
 * and ads made for it are removed again unless something has come to use them.
 */
export async function importPerformance(db: Db, clientId: string, plan: ImportPlan, filename: string): Promise<ImportResult> {
  const client = (await must(db.from('mkt_clients').select('*').eq('id', clientId).maybeSingle(), 'client')) as unknown as Client | null
  if (!client) throw new MarketingError('Choose a client.')
  const hash = await planHash(plan)
  const counts = { campaignsCreated: 0, adsCreated: 0, rows: plan.rows.length, errors: plan.errors.length, inserted: 0, updated: 0, unchanged: 0 }
  const duplicate = async (id: string): Promise<ImportResult> => {
    await log(db, 'performance.import_duplicate', { type: 'import', id, clientId }, { rows: plan.rows.length })
    return { ...counts, importId: id, duplicateOf: id }
  }
  const earlier = await findDuplicate(db, clientId, hash)
  if (earlier) return duplicate(earlier)

  const { data: made, error: madeError } = await db.from('mkt_imports').insert({
    kind: 'performance', client_id: clientId, filename, status: 'applying', content_hash: hash,
    rows_total: plan.rows.length + plan.errors.length, rows_ok: plan.rows.length, rows_error: plan.errors.length, errors: plan.errors.slice(0, 200),
  }).select('id').single()
  if ((madeError as { code?: string } | null)?.code === '23505') {
    // The same file arrived twice at once; the other one is applying it.
    const other = await findDuplicate(db, clientId, hash)
    if (other) return duplicate(other)
  }
  const imported = (await must(Promise.resolve({ data: made, error: madeError }), 'import')) as { id: string }

  const createdAds: string[] = []
  const createdCampaigns: string[] = []
  const resolved: Record<string, unknown>[] = []
  try {
    const campaigns = await list<{ id: string; name: string; external_id: string | null }>(db.from('mkt_campaigns').select('id, name, external_id').eq('client_id', clientId), 'campaigns')
    const ads = await list<{ id: string; name: string; external_id: string | null; campaign_id: string }>(db.from('mkt_ads').select('id, name, external_id, campaign_id').eq('client_id', clientId), 'ads')
    const concepts = await conceptIndex(db, clientId)

    for (const row of plan.rows) {
      // A row that names an ad and no campaign belongs to the campaign that ad is already in, or to one holding
      // campaign for such rows. Without this every such row made a campaign of its own, and a second run doubled the figures.
      const orphan = !row.campaign && !row.campaignId
      const knownAd = orphan ? ads.find((a) => (row.adId && a.external_id === row.adId) || (!row.adId && a.name === row.ad)) : undefined
      const campaignName = row.campaign ?? (orphan ? 'Imported campaign' : null)
      let campaign = (knownAd ? campaigns.find((c) => c.id === knownAd.campaign_id) : undefined)
        ?? campaigns.find((c) => (row.campaignId && c.external_id === row.campaignId) || (!row.campaignId && campaignName && c.name === campaignName))
        ?? (row.campaignId ? campaigns.find((c) => !c.external_id && c.name === row.campaign) : undefined)
      if (!campaign) {
        // It was running at the platform before we saw it: externally live, approved by nobody here. What the
        // platform calls its state is not in a performance export, so it is recorded as unknown.
        const made = await insertOrFind<typeof campaigns[number]>(db, 'mkt_campaigns', {
          client_id: clientId, name: campaignName ?? row.campaignId!, external_id: row.campaignId, data_source: 'import', import_id: imported.id,
          origin: 'external', status: 'published', external_status: 'unknown',
        }, 'id, name, external_id', () => db.from('mkt_campaigns').select('id, name, external_id').eq('client_id', clientId).eq('platform', 'meta').eq('external_id', row.campaignId ?? '').maybeSingle())
        campaign = made.row
        campaigns.push(campaign)
        if (made.created) {
          createdCampaigns.push(campaign.id)
          counts.campaignsCreated++
        }
      } else if (row.campaignId && !campaign.external_id) {
        await must(db.from('mkt_campaigns').update({ external_id: row.campaignId }).eq('id', campaign.id).select(), 'campaign id')
        campaign.external_id = row.campaignId
      }

      let adId: string | null = null
      if (row.ad || row.adId) {
        let ad = ads.find((a) => (row.adId && a.external_id === row.adId) || (!row.adId && a.name === row.ad && a.campaign_id === campaign!.id))
          ?? (row.adId ? ads.find((a) => !a.external_id && a.name === row.ad && a.campaign_id === campaign!.id) : undefined)
        if (!ad) {
          const match = row.ad ? concepts(row.ad) : null
          const made = await insertOrFind<typeof ads[number]>(db, 'mkt_ads', {
            client_id: clientId, campaign_id: campaign.id, adset_name: row.adset, name: row.ad ?? row.adId!, external_id: row.adId,
            concept_id: match?.conceptId ?? null, angle_id: match?.angleId ?? null, hook_id: match?.hookId ?? null,
            // The file shows it was served on this day; that is all it shows.
            publication_status: 'unknown', delivery_status: 'unknown', status_source: 'import', import_id: imported.id,
          }, 'id, name, external_id, campaign_id', () => db.from('mkt_ads').select('id, name, external_id, campaign_id').eq('client_id', clientId).eq('external_id', row.adId ?? '').maybeSingle())
          ad = made.row
          ads.push(ad)
          if (made.created) {
            createdAds.push(ad.id)
            counts.adsCreated++
          }
        } else if (row.adId && !ad.external_id) {
          await must(db.from('mkt_ads').update({ external_id: row.adId }).eq('id', ad.id).select(), 'ad id')
          ad.external_id = row.adId
        }
        adId = ad.id
      }

      resolved.push({
        campaign_id: campaign.id, ad_id: adId, day: row.day, spend: row.spend, impressions: row.impressions, reach: row.reach,
        clicks: row.clicks, landing_views: row.landingViews, platform_leads: row.platformLeads,
      })
    }
  } catch (error) {
    // Nothing has been written to the figures yet. Say so on the import, and take back what was made for it.
    await failImport(db, imported.id, error instanceof Error ? error.message : 'the records could not be created', createdAds, createdCampaigns)
    throw error
  }

  const applied = await db.rpc('mkt_apply_performance_import', { p_import: imported.id, p_rows: resolved })
  if (applied.error) {
    await failImport(db, imported.id, applied.error.message ?? 'the figures could not be written', createdAds, createdCampaigns)
    await must(Promise.resolve(applied), 'apply import')
  }
  const [result] = (applied.data ?? []) as { inserted: number; updated: number; unchanged: number; status: string; error: string | null }[]
  if (result?.status !== 'done') {
    await log(db, 'performance.import_failed', { type: 'import', id: imported.id, clientId }, { rows: plan.rows.length })
    throw new MarketingError(`Nothing was imported: ${result?.error ?? 'the figures could not be written'}. The import is recorded as failed, and no figure on file was changed.`)
  }
  Object.assign(counts, { inserted: Number(result.inserted), updated: Number(result.updated), unchanged: Number(result.unchanged) })

  await markDelivery(db, clientId)
  await log(db, 'performance.imported', { type: 'import', id: imported.id, clientId }, {
    rows: plan.rows.length, errors: plan.errors.length, campaignsCreated: counts.campaignsCreated, adsCreated: counts.adsCreated,
    inserted: counts.inserted, updated: counts.updated, unchanged: counts.unchanged,
  })
  return { ...counts, importId: imported.id, duplicateOf: null }
}

/** An import that stopped before its figures were written: recorded as failed, its new records removed unless something uses them. */
async function failImport(db: Db, importId: string, message: string, ads: string[], campaigns: string[]): Promise<void> {
  await db.from('mkt_imports').update({ status: 'failed', error: message.replace(/^marketing:\s*/, '').slice(0, 500), finished_at: new Date().toISOString() }).eq('id', importId).eq('status', 'applying')
  if (ads.length) {
    const used = new Set((await list<{ ad_id: string }>(db.from('mkt_performance').select('ad_id').in('ad_id', ads), 'figures')).map((r) => r.ad_id))
    const free = ads.filter((id) => !used.has(id))
    if (free.length) await db.from('mkt_ads').delete().in('id', free).eq('import_id', importId)
  }
  if (campaigns.length) {
    const [withAds, withFigures] = await Promise.all([
      list<{ campaign_id: string }>(db.from('mkt_ads').select('campaign_id').in('campaign_id', campaigns), 'ads'),
      list<{ campaign_id: string }>(db.from('mkt_performance').select('campaign_id').in('campaign_id', campaigns), 'figures'),
    ])
    const used = new Set([...withAds, ...withFigures].map((r) => r.campaign_id))
    const free = campaigns.filter((id) => !used.has(id))
    if (free.length) await db.from('mkt_campaigns').delete().in('id', free).eq('import_id', importId)
  }
  await log(db, 'performance.import_failed', { type: 'import', id: importId })
}

/** Match an ad's name to a concept through the naming convention. Returns null rather than guess. */
export async function conceptIndex(db: Db, clientId: string): Promise<(name: string) => { conceptId: string; angleId: string | null; hookId: string | null } | null> {
  const cts = await list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', clientId), 'client treatments')
  const playbookIds = cts.map((c) => c.playbook_id).filter((x): x is string => Boolean(x))
  if (!playbookIds.length) return () => null
  const [treatments, angles, concepts] = await Promise.all([
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
    list<Angle>(db.from('mkt_angles').select('*').in('playbook_id', playbookIds), 'angles'),
    list<Concept>(db.from('mkt_concepts').select('*').in('playbook_id', playbookIds), 'concepts'),
  ])
  const links = concepts.length ? await list<ConceptAngle>(db.from('mkt_concept_angles').select('*').in('concept_id', concepts.map((c) => c.id)), 'links') : []
  const hooks = concepts.length ? await list<Hook>(db.from('mkt_hooks').select('*').in('concept_id', concepts.map((c) => c.id)), 'hooks') : []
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

/**
 * Set each ad's delivery from the figures on file: impressions on a day are
 * delivery on that day. An ad nobody has confirmed by hand moves from
 * "unknown" to "delivering" or "stopped"; a status a person confirmed is not
 * overwritten by an import. A status derived here is recorded as derived
 * (`status_source` stops being 'manual'), so the next import can move an ad
 * from "delivering" to "stopped" instead of taking the first answer for a
 * person's.
 */
export async function markDelivery(db: Db, clientId: string, today = new Date().toISOString().slice(0, 10)): Promise<void> {
  const ads = await list<{ id: string; delivery_status: string; status_source: string; first_delivery_on: string | null }>(db.from('mkt_ads').select('id, delivery_status, status_source, first_delivery_on').eq('client_id', clientId), 'ads')
  const figures = await list<{ ad_id: string; day: string; impressions: number; source: string }>(db.from('mkt_performance').select('ad_id, day, impressions, source').eq('client_id', clientId).not('ad_id', 'is', null), 'figures')
  for (const ad of ads) {
    const served = figures.filter((f) => f.ad_id === ad.id && Number(f.impressions) > 0).sort((a, b) => (a.day < b.day ? -1 : 1))
    const days = served.map((f) => f.day)
    if (!days.length) continue
    const first = days[0]
    const last = days.at(-1)!
    const recent = (Date.parse(today) - Date.parse(last)) / 86_400_000 <= 3
    const patch: Record<string, unknown> = { first_delivery_on: ad.first_delivery_on && ad.first_delivery_on < first ? ad.first_delivery_on : first, last_delivery_on: last }
    if (ad.status_source !== 'manual' || ad.delivery_status === 'unknown') {
      patch.delivery_status = recent ? 'delivering' : 'stopped'
      if (recent) patch.publication_status = 'published'
      if (ad.status_source === 'manual') patch.status_source = served.at(-1)!.source === 'sync' ? 'sync' : 'import'
    }
    await must(db.from('mkt_ads').update(patch).eq('id', ad.id).select(), 'ad delivery')
  }
}

/**
 * Undo an import, in the database and in one transaction (mkt_rollback_import):
 * every figure it replaced is restored, every figure it added goes, and a
 * figure a later import, a sync or a person has replaced since is left as it
 * is. Campaigns, ads and research it created go unless something has come to
 * depend on them. Rolling back needs the approve permission, or to be the
 * person who ran the import.
 */
export async function rollbackImport(db: Db, importId: string): Promise<{ restored: number; removed: number; kept: number } | null> {
  const row = (await must(db.from('mkt_imports').select('*').eq('id', importId).maybeSingle(), 'import')) as { id: string; status: string; client_id: string | null } | null
  if (!row || row.status === 'rolled_back') return null
  const { data, error } = await db.rpc('mkt_rollback_import', { p_import: importId })
  if (error?.code === '42501') throw new MarketingError('Rolling back an import needs the approve permission, or to be the person who ran it.')
  await must(Promise.resolve({ data, error }), 'rollback')
  const [counts] = (data ?? []) as { restored: number; removed: number; kept: number }[]
  if (row.client_id) await markDelivery(db, row.client_id)
  const result = { restored: Number(counts?.restored ?? 0), removed: Number(counts?.removed ?? 0), kept: Number(counts?.kept ?? 0) }
  await log(db, 'import.rolled_back', { type: 'import', id: importId, clientId: row.client_id }, result)
  return result
}

// -------------------------------------------------------------- experiments
export interface Evaluation {
  result: string
  evidenceStatus: NonNullable<Experiment['evidence_status']>
  confidence: 'low' | 'medium' | 'high'
  decision: string
  learning: string
  nextAction: string
  /** The figures the judgement was made on, frozen. */
  figures: Record<string, unknown>
}

/**
 * Record an evaluation. The experiment is completed, the figures it was judged
 * on are kept with it, and a learning is written as an OBSERVATION: it becomes
 * master intelligence only when someone with that permission approves it.
 */
export async function evaluateExperiment(db: Db, experimentId: string, e: Evaluation, userId: string | null): Promise<{ learningId: string | null }> {
  const experiment = (await must(db.from('mkt_experiments').select('*').eq('id', experimentId).maybeSingle(), 'experiment')) as unknown as Experiment | null
  if (!experiment) throw new MarketingError('That experiment does not exist.')
  if (!e.result.trim()) throw new MarketingError('Say what happened before recording an evaluation.')
  const now = new Date().toISOString()
  await must(db.from('mkt_experiments').update({
    status: 'completed', result: e.result, evidence_status: e.evidenceStatus, confidence: e.confidence, decision: e.decision, learning: e.learning,
    next_action: e.nextAction, evaluation: e.figures, evaluated_by: userId, evaluated_at: now, updated_at: now,
  }).eq('id', experimentId).select(), 'evaluation')

  let learningId: string | null = null
  if (e.learning.trim()) {
    const ct = experiment.client_treatment_id
      ? ((await must(db.from('mkt_client_treatments').select('treatment_id').eq('id', experiment.client_treatment_id).maybeSingle(), 'client treatment')) as { treatment_id: string } | null)
      : null
    const fields = {
      experiment_id: experiment.id, client_id: experiment.client_id, treatment_id: ct?.treatment_id ?? null, angle_id: experiment.angle_id, concept_id: experiment.concept_id,
      // The learning is what the person wrote as the learning; what happened, with its numbers, is the evidence for it.
      // (Before, the learning text was dropped and the decision was filed as "evidence".)
      title: experiment.title, outcome: e.learning.trim(), evidence: e.result, confidence: e.confidence, application: e.nextAction,
      limitations: [experiment.design === 'observational' ? 'Observational: delivery was chosen by the platform, not randomised.' : '', experiment.confounders].filter(Boolean).join(' '),
      dimensions: { category: experiment.category, design: experiment.design, evidence_status: e.evidenceStatus },
    }
    // Evaluating again corrects the observation already on file; it does not leave two that disagree. One that was approved or rejected is a decision and is left alone.
    const [had] = await list<{ id: string }>(db.from('mkt_learnings').select('id').eq('experiment_id', experiment.id).in('status', ['observation', 'proposed']).order('created_at').limit(1), 'learning')
    const row = had
      ? ((await must(db.from('mkt_learnings').update(fields).eq('id', had.id).select('id').single(), 'learning')) as { id: string })
      : ((await must(db.from('mkt_learnings').insert(fields).select('id').single(), 'learning')) as { id: string })
    learningId = row.id
  }
  if (e.nextAction.trim()) {
    const { error } = await db.from('mkt_tasks').insert({
      client_id: experiment.client_id, title: `Next action: ${e.nextAction.slice(0, 140)}`, category: 'experiment', entity_type: 'experiment', entity_id: experiment.id,
      assignee_id: experiment.owner_id, dedupe_key: `experiment-next:${experiment.id}`,
    })
    if (error && error.code !== '23505') throw new Error(`next action task: ${error.message}`)
  }
  await log(db, 'experiment.evaluated', { type: 'experiment', id: experiment.id, clientId: experiment.client_id }, { evidence_status: e.evidenceStatus, confidence: e.confidence })
  return { learningId }
}

/** Approve a learning as master intelligence: it becomes a knowledge item that cites the experiment. */
export async function promoteLearning(db: Db, learningId: string, userId: string): Promise<string> {
  const l = (await must(db.from('mkt_learnings').select('*').eq('id', learningId).maybeSingle(), 'learning')) as Record<string, string | null> | null
  if (!l) throw new MarketingError('That learning does not exist.')
  if (l.knowledge_id) return l.knowledge_id
  const code = `LEARN-${String(l.id).slice(0, 8).toUpperCase()}`
  const knowledge = (await must(db.from('mkt_knowledge').insert({
    code, title: l.title, category: 'learning', evidence_class: 'validated_finding', confidence: l.confidence, status: 'approved', approved_by: userId,
    body: [`Outcome: ${l.outcome}`, l.evidence && `Evidence: ${l.evidence}`, l.limitations && `Limitations: ${l.limitations}`, l.application && `Apply: ${l.application}`, l.not_when && `Not when: ${l.not_when}`].filter(Boolean).join('\n\n'),
    source: 'ClearAdvance experiment', last_reviewed: new Date().toISOString().slice(0, 10),
  }).select('id').single(), 'knowledge')) as { id: string }
  await must(db.from('mkt_learnings').update({ status: 'approved', knowledge_id: knowledge.id }).eq('id', learningId).select(), 'learning')
  await log(db, 'learning.promoted', { type: 'learning', id: learningId }, { knowledge_code: code })
  return knowledge.id
}

export { nextShort }
