'use server'

import { date, nullable, run, text } from '@/lib/marketing/actions'
import { MarketingError, log, must, promoteLearning, type Db } from '@/lib/marketing/service'
import type { Learning } from '@/lib/marketing/types'

/**
 * A learning has a path: observation -> proposed -> approved, or rejected.
 *
 * What one clinic's figures showed is an observation. Anyone working on the
 * account may write it down and propose it; only someone who may publish
 * master intelligence can make it a rule for every client, and when they do
 * it becomes a knowledge item that cites where it came from.
 */

const uuid = (value: string | null): string | null => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : null)

function fields(form: FormData) {
  const title = text(form, 'title')
  if (!title) throw new MarketingError('Give the learning a title.')
  const outcome = text(form, 'outcome')
  if (!outcome) throw new MarketingError('Say what happened.')
  const confidence = text(form, 'confidence')
  return {
    title, outcome, evidence: text(form, 'evidence'), limitations: text(form, 'limitations'),
    confidence: ['low', 'medium', 'high'].includes(confidence) ? confidence : 'low',
    application: text(form, 'application'), not_when: text(form, 'not_when'), review_date: date(form, 'review_date'),
  }
}

async function load(db: Db, id: string): Promise<Learning> {
  const row = (await must(db.from('mkt_learnings').select('*').eq('id', id).maybeSingle(), 'learning')) as unknown as Learning | null
  if (!row) throw new MarketingError('That learning does not exist.')
  return row
}

export async function addLearning(form: FormData) {
  await run('/marketing/learnings', 'write', async ({ db }) => {
    const row = (await must(db.from('mkt_learnings').insert({
      ...fields(form), client_id: uuid(nullable(form, 'client_id')), treatment_id: uuid(nullable(form, 'treatment_id')),
      angle_id: uuid(nullable(form, 'angle_id')), concept_id: uuid(nullable(form, 'concept_id')),
      // Entered by a person, not produced by an evaluation: the record says so.
      dimensions: { origin: 'manual' }, status: 'observation',
    }).select('id').single(), 'learning')) as { id: string }
    await log(db, 'learning.created', { type: 'learning', id: row.id, clientId: uuid(nullable(form, 'client_id')) }, { origin: 'manual' })
    return { to: `/marketing/learnings#${row.id}`, ok: 'Recorded as an observation.' }
  })
}

export async function saveLearning(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/learnings#${id}`, 'write', async ({ db }) => {
    const row = await load(db, id)
    // Once approved, the text lives on as a knowledge item with its own versions; changing it here would leave the two disagreeing.
    if (row.status === 'approved') throw new MarketingError('This learning is approved. Edit the knowledge item it became.')
    await must(db.from('mkt_learnings').update(fields(form)).eq('id', id).select(), 'learning')
    await log(db, 'learning.edited', { type: 'learning', id, clientId: row.client_id })
    return { ok: 'Learning saved.' }
  })
}

export async function proposeLearning(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/learnings#${id}`, 'write', async ({ db }) => {
    const row = await load(db, id)
    if (row.status !== 'observation') throw new MarketingError('Only an observation can be proposed.')
    if (!row.evidence.trim() || !row.limitations.trim()) throw new MarketingError('State the evidence and the limitations before proposing this for the master library.')
    await must(db.from('mkt_learnings').update({ status: 'proposed' }).eq('id', id).select(), 'learning')
    await log(db, 'learning.proposed', { type: 'learning', id, clientId: row.client_id })
    return { ok: 'Proposed for the master library.' }
  })
}

export async function approveLearning(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/learnings#${id}`, 'publish_master', async ({ db, session }) => {
    const row = await load(db, id)
    if (row.status === 'rejected') throw new MarketingError('This learning was rejected. Return it to an observation first.')
    const knowledgeId = await promoteLearning(db, id, session.id)
    return { to: `/marketing/intelligence/${knowledgeId}`, ok: 'Approved. The learning is now this knowledge item.' }
  })
}

export async function rejectLearning(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/learnings#${id}`, 'publish_master', async ({ db }) => {
    const row = await load(db, id)
    if (row.status === 'approved') throw new MarketingError('This learning is already master intelligence. Archive the knowledge item instead.')
    await must(db.from('mkt_learnings').update({ status: 'rejected' }).eq('id', id).select(), 'learning')
    await log(db, 'learning.rejected', { type: 'learning', id, clientId: row.client_id })
    return { ok: 'Rejected. The observation is kept.' }
  })
}

/** Back from proposed or rejected to a plain observation, so it can be reworked. */
export async function reopenLearning(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/learnings#${id}`, 'write', async ({ db, can }) => {
    const row = await load(db, id)
    if (row.status !== 'proposed' && row.status !== 'rejected') return
    if (row.status === 'rejected' && !can('publish_master')) throw new MarketingError('Reopening a rejected learning needs the permission to publish master intelligence.')
    await must(db.from('mkt_learnings').update({ status: 'observation' }).eq('id', id).select(), 'learning')
    await log(db, 'learning.reopened', { type: 'learning', id, clientId: row.client_id }, { from: row.status })
    return { ok: 'Returned to an observation.' }
  })
}
