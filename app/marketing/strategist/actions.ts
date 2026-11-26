'use server'

import { run, text } from '@/lib/marketing/actions'
import { aiFromEnv } from '@/lib/marketing/ai/provider'
import { ask, readRefs, type DraftProposal, type MessageMeta } from '@/lib/marketing/ai/strategist'
import { nextShort } from '@/lib/marketing/naming'
import { MarketingError, list, log, must, type Db } from '@/lib/marketing/service'
import type { Angle, Brief, Client, Concept, Playbook, Treatment } from '@/lib/marketing/types'

/**
 * The strategist's two actions: ask, and turn one proposed draft into a
 * record.
 *
 * Asking writes the exchange to the asker's own conversation and nothing else.
 * Creating a draft is the only way anything a model proposed becomes a record,
 * and it is a person doing it: this action runs as them, under their
 * permissions and row level security, creates exactly one draft-state record,
 * and logs that it was an AI proposal a named person approved. The model is
 * not called here and has no way to call this.
 */

const BACK = '/marketing/strategist'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function askStrategist(form: FormData) {
  const given = text(form, 'conversation_id')
  const conversationId = UUID.test(given) ? given : crypto.randomUUID()
  await run(`${BACK}?c=${conversationId}`, null, async ({ db, session, can }) => {
    // A read-only reviewer may read records; spending on a model call is for people who can write.
    const provider = can('write') ? aiFromEnv() : null
    await ask(db, provider, text(form, 'question'), conversationId, { id: session.id })
    return { to: `${BACK}?c=${conversationId}#latest` }
  })
}

async function clientByCode(db: Db, code: string | undefined): Promise<Client | null> {
  return code ? ((await must(db.from('mkt_clients').select('*').eq('code', code).maybeSingle(), 'client')) as unknown as Client | null) : null
}

/** Create the one record a draft describes. Always in a draft state; never approved, published or sent. */
async function create(db: Db, draft: DraftProposal, key: string): Promise<{ kind: string; id: string; where: string }> {
  const client = await clientByCode(db, draft.client_code)
  if (draft.client_code && !client) throw new MarketingError(`The draft names a client (${draft.client_code}) that does not exist.`)
  const note = 'Proposed by the AI strategist and created by a person. Check it against the records before relying on it.'

  if (draft.type === 'task') {
    const row = (await must(db.from('mkt_tasks').insert({ client_id: client?.id ?? null, title: draft.title, body: `${draft.body}\n\n${note}`.trim(), category: 'general', dedupe_key: key }).select('id').single(), 'task')) as { id: string }
    return { kind: 'task', id: row.id, where: `/marketing/tasks?task=${row.id}` }
  }

  if (draft.type === 'experiment') {
    if (!client) throw new MarketingError('An experiment belongs to a client, and this draft names none.')
    const row = (await must(db.from('mkt_experiments').insert({
      client_id: client.id, title: draft.title, category: draft.category ?? 'concept', design: 'observational', status: 'draft',
      hypothesis: draft.hypothesis ?? draft.body, objective: draft.hypothesis ? draft.body : '', confounders: note,
    }).select('id').single(), 'experiment')) as { id: string }
    return { kind: 'experiment', id: row.id, where: `/marketing/testing/${row.id}` }
  }

  if (draft.type === 'concept') {
    const treatment = draft.treatment_code ? ((await must(db.from('mkt_treatments').select('*').eq('code', draft.treatment_code).maybeSingle(), 'treatment')) as unknown as Treatment | null) : null
    const playbook = treatment ? ((await must(db.from('mkt_playbooks').select('*').eq('treatment_id', treatment.id).maybeSingle(), 'playbook')) as unknown as Playbook | null) : null
    const angle = playbook && draft.angle_code ? ((await must(db.from('mkt_angles').select('*').eq('playbook_id', playbook.id).eq('code', draft.angle_code).maybeSingle(), 'angle')) as unknown as Angle | null) : null
    if (!treatment || !playbook || !angle) throw new MarketingError('A concept needs a treatment and one of its angles, by code. This draft does not name ones that exist.')
    const siblings = await list<Pick<Concept, 'code' | 'short_code'>>(db.from('mkt_concepts').select('code, short_code').eq('playbook_id', playbook.id), 'concepts')
    const short = nextShort('C', siblings.filter((c) => c.code.startsWith(`${angle.code}-`)).map((c) => c.short_code))
    // Held for review like any starter content, and marked as a model's draft wherever the concept is shown.
    const row = (await must(db.from('mkt_concepts').insert({
      playbook_id: playbook.id, client_id: client?.id ?? null, code: `${angle.code}-${short}`, short_code: short, title: draft.title, idea: draft.body,
      hypothesis: draft.hypothesis ?? null, awareness: angle.awareness, requires: angle.requires, origin: 'ai_draft', review_state: 'needs_review',
    }).select('id').single(), 'concept')) as { id: string }
    await must(db.from('mkt_concept_angles').insert({ concept_id: row.id, angle_id: angle.id, is_primary: true }), 'concept angle')
    return { kind: 'concept', id: row.id, where: `/marketing/playbooks/${treatment.code}/concepts/${row.id}` }
  }

  const brief = draft.brief_code ? ((await must(db.from('mkt_briefs').select('id, code, client_id').eq('code', draft.brief_code).maybeSingle(), 'brief')) as unknown as Pick<Brief, 'id' | 'code' | 'client_id'> | null) : null
  if (!brief) throw new MarketingError('A brief note needs the code of a brief that exists, and this draft does not have one.')
  // A comment beside the brief. The brief itself, and its approval, are not touched.
  await must(db.from('mkt_comments').insert({ entity_type: 'brief', entity_id: brief.id, body: `AI-drafted note, added by a person: ${draft.title}\n\n${draft.body}`.trim() }), 'comment')
  return { kind: 'brief', id: brief.id, where: `/marketing/studio/${brief.id}` }
}

export async function createDraft(form: FormData) {
  const conversationId = text(form, 'conversation_id')
  await run(UUID.test(conversationId) ? `${BACK}?c=${conversationId}` : BACK, 'write', async ({ db, session }) => {
    const messageId = text(form, 'message_id')
    const index = Number(text(form, 'index'))
    if (!UUID.test(messageId) || !Number.isInteger(index) || index < 0) throw new MarketingError('That draft does not exist.')
    // Row level security returns the message only to the person whose conversation it is.
    const message = (await must(db.from('mkt_ai_messages').select('id, role, refs').eq('id', messageId).maybeSingle(), 'message')) as { id: string; role: string; refs: unknown } | null
    const { meta } = readRefs(message?.refs)
    const draft = meta?.drafts?.[index]
    if (!message || message.role !== 'assistant' || !meta || !draft) throw new MarketingError('That draft does not exist.')
    if (meta.created?.[String(index)]) throw new MarketingError('That draft has already been created.')

    const made = await create(db, draft, `ai-draft:${messageId}:${index}`)
    const next: MessageMeta = { ...meta, created: { ...(meta.created ?? {}), [String(index)]: { kind: made.kind, id: made.id, by: session.id } } }
    const others = (Array.isArray(message.refs) ? message.refs : []).filter((r) => !(r && typeof r === 'object' && (r as { kind?: unknown }).kind === 'meta'))
    await must(db.from('mkt_ai_messages').update({ refs: [next, ...others] }).eq('id', messageId).select('id'), 'message')
    // actor_kind 'user': the model recommended, a person acted. The detail says where the idea came from.
    await log(db, 'ai.draft_created', { type: made.kind, id: made.id }, { ai_draft: true, draft_type: draft.type, message_id: messageId, index, provider: meta.provider ?? null, model: meta.model ?? null })
    return { ok: `Draft created: ${draft.title.slice(0, 80)}. It is a draft; review it where it lives.`, to: `${BACK}?c=${conversationId}` }
  })
}
