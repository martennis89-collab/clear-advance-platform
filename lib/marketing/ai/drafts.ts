import { scanCopy } from '../brief'
import { addDays } from '../funnel'
import { nextShort } from '../naming'
import { createBrief, list, log, must, MarketingError, type Db } from '../service'
import { applicability } from '../status'
import { EXPERIMENT_CATEGORIES, FORMATS, type Angle, type Brief, type Client, type ClientTreatment, type Concept, type Playbook, type Treatment } from '../types'

/**
 * Drafts a model may PROPOSE, and the one path by which a proposal becomes a
 * record: a person pressing "Create this draft".
 *
 * A proposal is read out of the reply as data. Only the types listed here are
 * accepted; anything else - "publish_ad", "campaign", "approve" - is dropped
 * before anyone sees it. Every field is capped, every code is checked against
 * the records the person can see, and a proposal that names something that
 * does not exist is shown as "cannot be created: unknown X" instead of being
 * created with a guess. Copy is screened by the same scanCopy a brief is.
 *
 * What is created is always in its first state: a to-do task, a draft brief,
 * hooks and concepts held for review, a draft offer, a draft observational
 * experiment, a draft report. Nothing here approves, publishes, sends or
 * spends, and the database's own approval guards would refuse it if it tried.
 */

export const DRAFT_TYPES = ['task', 'creative_brief', 'hooks', 'concept', 'offer', 'experiment', 'weekly_plan', 'client_report', 'brief_note'] as const
export type DraftType = (typeof DRAFT_TYPES)[number]

export const DRAFT_LABELS: Record<DraftType, string> = {
  task: 'Task',
  creative_brief: 'Creative brief',
  hooks: 'Hooks',
  concept: 'Concept',
  offer: 'Offer',
  experiment: 'Experiment',
  weekly_plan: 'Weekly production plan',
  client_report: 'Client report',
  brief_note: 'Note on a brief',
}

export interface DraftProposal {
  type: DraftType
  title: string
  body: string
  client_code?: string
  treatment_code?: string
  angle_code?: string
  concept_code?: string
  brief_code?: string
  hypothesis?: string
  category?: string
  format?: string
  hooks?: string[]
  items?: string[]
  period?: 'last_week' | 'last_month'
}

export const LIMITS = { drafts: 5, title: 200, body: 2000, hypothesis: 600, hooks: 6, items: 10, line: 200 }

const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const code = (value: unknown): string | undefined => {
  const s = str(value, 40).toUpperCase()
  return /^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(s) ? s : undefined
}
const strings = (value: unknown, n: number): string[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const out = value.map((v) => str(v, LIMITS.line)).filter(Boolean).slice(0, n)
  return out.length ? out : undefined
}

/** One proposal, normalised; null when it is not one of the accepted types or has no title. */
export function normaliseDraft(item: unknown): DraftProposal | null {
  if (!item || typeof item !== 'object') return null
  const d = item as Record<string, unknown>
  const type = DRAFT_TYPES.find((t) => t === d.type)
  const title = str(d.title, LIMITS.title)
  if (!type || !title) return null
  const category = str(d.category, 40)
  const format = str(d.format, 40)
  const period = d.period === 'last_week' || d.period === 'last_month' ? d.period : undefined
  return {
    type, title, body: str(d.body, LIMITS.body),
    client_code: code(d.client_code), treatment_code: code(d.treatment_code), angle_code: code(d.angle_code), concept_code: code(d.concept_code), brief_code: code(d.brief_code),
    hypothesis: str(d.hypothesis, LIMITS.hypothesis) || undefined,
    category: (EXPERIMENT_CATEGORIES as readonly string[]).includes(category) ? category : undefined,
    format: format in FORMATS ? format : undefined,
    hooks: strings(d.hooks, LIMITS.hooks),
    items: strings(d.items, LIMITS.items),
    period,
  }
}

/**
 * Read the optional drafts block out of a model's reply. Returns the reply
 * without the block, and the drafts that are well formed. Anything malformed -
 * JSON that does not parse, a type that is not accepted, a draft with no
 * title - is dropped silently: a broken proposal is not an error worth
 * showing, and it is certainly not something to act on.
 */
export function proposeDrafts(reply: string): { text: string; drafts: DraftProposal[] } {
  const fenced = [...reply.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g)].filter((m) => /"drafts"\s*:/.test(m[1])).at(-1)
  let raw: string | null = fenced?.[1] ?? null
  let text = fenced ? (reply.slice(0, fenced.index) + reply.slice(fenced.index! + fenced[0].length)).trim() : reply.trim()
  if (!raw) {
    // Unfenced, at the very end of the reply.
    const start = reply.lastIndexOf('{"drafts"')
    if (start >= 0 && reply.trimEnd().endsWith('}')) {
      raw = reply.slice(start)
      text = reply.slice(0, start).trim()
    }
  }
  if (!raw) return { text: reply.trim(), drafts: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { text: reply.trim(), drafts: [] }
  }
  const items = parsed && typeof parsed === 'object' && Array.isArray((parsed as { drafts?: unknown }).drafts) ? (parsed as { drafts: unknown[] }).drafts : null
  if (!items) return { text: reply.trim(), drafts: [] }
  const drafts = items.slice(0, LIMITS.drafts).map(normaliseDraft).filter((d): d is DraftProposal => d !== null)
  return { text: text || reply.trim(), drafts }
}

// ------------------------------------------------------------ validation
export interface Resolved {
  client?: Client
  treatment?: Treatment
  playbook?: Playbook
  angle?: Angle
  concept?: Concept
  brief?: Pick<Brief, 'id' | 'code' | 'client_id'>
  clientTreatment?: ClientTreatment
}

export interface DraftCheck {
  /** False: the draft cannot be created, for the reasons in `problems`. */
  ok: boolean
  problems: string[]
  /** What will happen that a person should know first ("created as a task instead"). */
  notes: string[]
  /** scanCopy flags on every piece of copy in the draft. A prompt to check, not a finding. */
  flags: string[]
  resolved: Resolved
}

const one = async <T,>(db: Db, table: string, column: string, value: string): Promise<T | null> =>
  (await must(db.from(table).select('*').eq(column, value).maybeSingle(), table)) as unknown as T | null

/** Check every reference in a draft against the records the asker can see. Reads only. */
export async function checkDraft(db: Db, draft: DraftProposal): Promise<DraftCheck> {
  const problems: string[] = []
  const notes: string[] = []
  const r: Resolved = {}
  const flags = scanCopy([draft.title, draft.body, draft.hypothesis ?? '', ...(draft.hooks ?? []), ...(draft.items ?? [])].join('\n'))

  if (draft.client_code) {
    r.client = (await one<Client>(db, 'mkt_clients', 'code', draft.client_code)) ?? undefined
    if (!r.client) problems.push(`unknown client ${draft.client_code}`)
    else if (r.client.status === 'archived') problems.push(`client ${draft.client_code} is archived`)
  }
  if (draft.concept_code) {
    r.concept = (await one<Concept>(db, 'mkt_concepts', 'code', draft.concept_code)) ?? undefined
    if (!r.concept) problems.push(`unknown concept ${draft.concept_code}`)
    else if (r.concept.client_id && r.client && r.concept.client_id !== r.client.id) problems.push(`concept ${draft.concept_code} belongs to another client`)
  }
  if (draft.treatment_code) {
    r.treatment = (await one<Treatment>(db, 'mkt_treatments', 'code', draft.treatment_code)) ?? undefined
    if (!r.treatment) problems.push(`unknown treatment ${draft.treatment_code}`)
  }
  if (draft.angle_code) {
    const angles = await list<Angle>(db.from('mkt_angles').select('*').eq('code', draft.angle_code).limit(2), 'angles')
    r.angle = angles.length === 1 ? angles[0] : undefined
    if (!r.angle) problems.push(`unknown angle ${draft.angle_code}`)
  }
  if (draft.brief_code) {
    r.brief = (await one<Pick<Brief, 'id' | 'code' | 'client_id'>>(db, 'mkt_briefs', 'code', draft.brief_code)) ?? undefined
    if (!r.brief) problems.push(`unknown brief ${draft.brief_code}`)
  }
  // The playbook is the concept's, or the angle's, or the treatment's - and they must agree.
  const playbookId = r.concept?.playbook_id ?? r.angle?.playbook_id ?? null
  if (playbookId) r.playbook = (await one<Playbook>(db, 'mkt_playbooks', 'id', playbookId)) ?? undefined
  else if (r.treatment) r.playbook = (await one<Playbook>(db, 'mkt_playbooks', 'treatment_id', r.treatment.id)) ?? undefined
  if (r.playbook && !r.treatment) r.treatment = (await one<Treatment>(db, 'mkt_treatments', 'id', r.playbook.treatment_id)) ?? undefined
  if (r.treatment && r.playbook && r.playbook.treatment_id !== r.treatment.id) problems.push(`the treatment ${r.treatment.code} does not match the angle or concept named`)
  if (r.angle && r.concept && r.angle.playbook_id !== r.concept.playbook_id) problems.push(`angle ${r.angle.code} and concept ${r.concept.code} are in different playbooks`)

  const need = (ok: unknown, what: string) => { if (!ok) problems.push(what) }
  switch (draft.type) {
    case 'creative_brief': {
      if (r.client && r.concept && r.treatment) {
        const cts = await list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', r.client.id).eq('treatment_id', r.treatment.id), 'client treatments')
        r.clientTreatment = cts.find((ct) => ct.status !== 'archived')
        const held = applicability(r.concept, r.client)
        if (r.clientTreatment && held.status === 'requires_review') notes.push(`${r.concept.code} is held for ${r.client.code} (${held.reason}); the brief will be refused until that is verified or someone who may approve decides.`)
        if (!r.clientTreatment) notes.push(`${r.client.code} has no ${r.treatment.code} treatment assigned, so this will be created as a task describing the brief.`)
      } else if (!problems.length) {
        notes.push('No client and concept that both exist are named, so this will be created as a task describing the brief.')
      }
      break
    }
    case 'hooks':
      need(draft.concept_code, 'a hook belongs to a concept, and this draft names none')
      need(draft.hooks?.length, 'the draft contains no hook text')
      break
    case 'concept':
      need(draft.angle_code, 'a concept needs one of its treatment\'s angles, by code')
      break
    case 'offer':
    case 'client_report':
      need(draft.client_code, `${draft.type === 'offer' ? 'an offer' : 'a client report'} belongs to a client, and this draft names none`)
      break
    case 'experiment':
      need(draft.client_code, 'an experiment belongs to a client, and this draft names none')
      break
    case 'weekly_plan':
      need(draft.items?.length, 'the plan lists no items')
      break
    case 'brief_note':
      need(draft.brief_code, 'a note on a brief needs the code of a brief')
      break
    case 'task':
      break
  }
  return { ok: problems.length === 0, problems, notes, flags, resolved: r }
}

// --------------------------------------------------------------- creation
export interface Created { kind: string; id: string; where: string; count?: number }

export interface CreateDeps {
  today: string
  now?: string
  /** The report builder from app/marketing/reports/build.ts; injected so this file does not import a page module. */
  buildReport?: (db: Db, client: Client, from: string, to: string, now: string) => Promise<unknown>
}

const NOTE = 'Proposed by the AI strategist and created by a person. Check it against the records before relying on it.'
const nextMonday = (today: string): string => {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay()
  return addDays(today, ((8 - dow) % 7) || 7)
}
const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80)

async function insertTask(db: Db, row: Record<string, unknown>): Promise<{ id: string; existed: boolean }> {
  const { data, error } = await db.from('mkt_tasks').insert(row).select('id').single()
  if (!error) return { id: (data as { id: string }).id, existed: false }
  if (error.code === '42501') throw new MarketingError('You do not have permission to do that.')
  if (error.code !== '23505') throw new Error(`task: ${error.message}`)
  const had = (await must(db.from('mkt_tasks').select('id').eq('dedupe_key', String(row.dedupe_key)).maybeSingle(), 'task')) as { id: string } | null
  if (!had) throw new MarketingError('That task already exists.')
  return { id: had.id, existed: true }
}

/** Create the record a checked draft describes. `key` makes the single-record types safe to press twice. */
export async function createFromDraft(db: Db, draft: DraftProposal, check: DraftCheck, key: string, deps: CreateDeps): Promise<Created> {
  if (!check.ok) throw new MarketingError(`This draft cannot be created: ${check.problems.join('; ')}.`)
  const r = check.resolved
  const clientId = r.client?.id ?? null
  const codes = [draft.client_code && `client ${draft.client_code}`, draft.treatment_code && `treatment ${draft.treatment_code}`, draft.angle_code && `angle ${draft.angle_code}`, draft.concept_code && `concept ${draft.concept_code}`].filter(Boolean).join(', ')

  switch (draft.type) {
    case 'task': {
      const t = await insertTask(db, { client_id: clientId, title: draft.title, body: `${draft.body}\n\n${NOTE}`.trim(), category: 'general', dedupe_key: key })
      return { kind: 'task', id: t.id, where: `/marketing/tasks?task=${t.id}` }
    }

    case 'creative_brief': {
      if (r.client && r.concept && r.clientTreatment) {
        const link = (await list<{ angle_id: string; is_primary: boolean }>(db.from('mkt_concept_angles').select('*').eq('concept_id', r.concept.id), 'concept angles')).find((l) => l.is_primary)
        const brief = await createBrief(db, {
          clientId: r.client.id, clientTreatmentId: r.clientTreatment.id, conceptId: r.concept.id, angleId: link?.angle_id ?? null,
          hookId: null, hookText: draft.hooks?.[0], offerId: null, awareness: r.concept.awareness?.[0] ?? null,
          format: draft.format ?? r.concept.formats?.[0] ?? 'static_4x5', cta: r.concept.cta ?? '', visualDirection: r.concept.visual ?? '',
          objective: draft.body || draft.title,
        })
        return { kind: 'brief', id: brief.id, where: `/marketing/studio/${brief.id}` }
      }
      const t = await insertTask(db, {
        client_id: clientId, title: `Write brief: ${draft.title}`.slice(0, 200), category: 'production', dedupe_key: key,
        body: [draft.body, codes ? `Named in the draft: ${codes}.` : '', check.notes.join(' '), NOTE].filter(Boolean).join('\n\n'),
      })
      return { kind: 'task', id: t.id, where: `/marketing/tasks?task=${t.id}` }
    }

    case 'hooks': {
      const concept = r.concept!
      const existing = await list<{ short_code: string }>(db.from('mkt_hooks').select('short_code').eq('concept_id', concept.id), 'hooks')
      const shorts = existing.map((h) => h.short_code)
      for (const text of draft.hooks!) {
        const short = nextShort('H', shorts)
        shorts.push(short)
        await must(db.from('mkt_hooks').insert({ concept_id: concept.id, short_code: short, text, language: /[а-я]/i.test(text) ? 'bg' : 'en', awareness: concept.awareness ?? [], origin: 'ai_draft', review_state: 'needs_review' }).select('id').single(), 'hook')
      }
      return { kind: 'concept', id: concept.id, where: `/marketing/playbooks/${concept.code.split('-')[0]}/concepts/${concept.id}`, count: draft.hooks!.length }
    }

    case 'concept': {
      const angle = r.angle!
      const treatmentCode = r.treatment?.code ?? angle.code.split('-')[0]
      const siblings = await list<Pick<Concept, 'code' | 'short_code'>>(db.from('mkt_concepts').select('code, short_code').eq('playbook_id', angle.playbook_id), 'concepts')
      const short = nextShort('C', siblings.filter((c) => c.code.startsWith(`${angle.code}-`)).map((c) => c.short_code))
      // Held for review like any starter content, and marked as a model's draft wherever the concept is shown.
      const row = (await must(db.from('mkt_concepts').insert({
        playbook_id: angle.playbook_id, client_id: clientId, code: `${angle.code}-${short}`, short_code: short, title: draft.title, idea: draft.body,
        hypothesis: draft.hypothesis ?? null, awareness: angle.awareness, requires: angle.requires, origin: 'ai_draft', review_state: 'needs_review',
      }).select('id').single(), 'concept')) as { id: string }
      await must(db.from('mkt_concept_angles').insert({ concept_id: row.id, angle_id: angle.id, is_primary: true }), 'concept angle')
      return { kind: 'concept', id: row.id, where: `/marketing/playbooks/${treatmentCode}/concepts/${row.id}` }
    }

    case 'offer': {
      const row = (await must(db.from('mkt_offers').insert({
        client_id: clientId, treatment_id: r.treatment?.id ?? null, title: draft.title, body: { outcome: draft.body }, status: 'draft',
      }).select('id').single(), 'offer')) as { id: string }
      return { kind: 'offer', id: row.id, where: `/marketing/clients/${r.client!.code}?tab=offers` }
    }

    case 'experiment': {
      const link = r.concept ? (await list<{ angle_id: string; is_primary: boolean }>(db.from('mkt_concept_angles').select('*').eq('concept_id', r.concept.id), 'concept angles')).find((l) => l.is_primary) : undefined
      const row = (await must(db.from('mkt_experiments').insert({
        client_id: clientId, concept_id: r.concept?.id ?? null, angle_id: r.angle?.id ?? link?.angle_id ?? null,
        title: draft.title, category: draft.category ?? 'concept', design: 'observational', status: 'draft',
        hypothesis: draft.hypothesis ?? draft.body, objective: draft.hypothesis ? draft.body : '', confounders: NOTE,
      }).select('id').single(), 'experiment')) as { id: string }
      return { kind: 'experiment', id: row.id, where: `/marketing/testing/${row.id}` }
    }

    case 'weekly_plan': {
      // Keyed by the week and the item, not by the message: the same plan pressed twice, or proposed twice, makes each task once.
      const week = nextMonday(deps.today)
      let first: string | null = null
      let made = 0
      for (const [i, item] of draft.items!.entries()) {
        const t = await insertTask(db, {
          client_id: clientId, title: item, category: 'production', due_date: addDays(week, Math.min(i, 4)),
          body: `Weekly production plan for the week of ${week}${r.client ? ` (${r.client.code})` : ''}: ${draft.title}\n\n${NOTE}`,
          dedupe_key: `ai-plan:${r.client?.code ?? 'agency'}:${week}:${slug(item)}`,
        })
        first ??= t.id
        if (!t.existed) made++
      }
      return { kind: 'task', id: first!, where: '/marketing/tasks', count: made }
    }

    case 'client_report': {
      if (!deps.buildReport) throw new MarketingError('Reports are drafted from the reports screen.')
      const now = deps.now ?? new Date().toISOString()
      const to = draft.period === 'last_week' ? addDays(deps.today, -1) : addDays(`${deps.today.slice(0, 7)}-01`, -1)
      const from = draft.period === 'last_week' ? addDays(to, -6) : `${to.slice(0, 7)}-01`
      const content = await deps.buildReport(db, r.client!, from, to, now)
      const row = (await must(db.from('mkt_reports').insert({
        client_id: r.client!.id, kind: draft.period === 'last_week' ? 'weekly' : 'monthly', title: `${r.client!.name}: ${draft.title}`.slice(0, 200),
        period_from: from, period_to: to, content, commentary: {}, status: 'draft',
      }).select('id').single(), 'report')) as { id: string }
      await log(db, 'report.drafted', { type: 'report', id: row.id, clientId: r.client!.id }, { kind: draft.period === 'last_week' ? 'weekly' : 'monthly', from, to, ai_draft: true })
      return { kind: 'report', id: row.id, where: `/marketing/reports/${row.id}` }
    }

    case 'brief_note': {
      const brief = r.brief!
      // A comment beside the brief. The brief itself, and its approval, are not touched.
      await must(db.from('mkt_comments').insert({ entity_type: 'brief', entity_id: brief.id, body: `AI-drafted note, added by a person: ${draft.title}\n\n${draft.body}`.trim() }), 'comment')
      return { kind: 'brief', id: brief.id, where: `/marketing/studio/${brief.id}` }
    }
  }
}
