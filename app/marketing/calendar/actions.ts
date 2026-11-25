'use server'

import { date, nullable, run, safeBack, text } from '@/lib/marketing/actions'
import { MarketingError, log, must } from '@/lib/marketing/service'
import { RECURRENCES, TASK_CATEGORIES, oneOf } from '../tasks/shared'

/**
 * The calendar changes dates on the records that own them: a task's due date,
 * an experiment's or a campaign's review date. It keeps no dates of its own.
 */

const back = (form: FormData) => safeBack(text(form, 'back'), '/marketing/calendar')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const MOVABLE = {
  task: { table: 'mkt_tasks', column: 'due_date', entity: 'task', action: 'task.rescheduled' },
  experiment_review: { table: 'mkt_experiments', column: 'review_date', entity: 'experiment', action: 'experiment.review_rescheduled' },
  campaign_review: { table: 'mkt_campaigns', column: 'review_date', entity: 'campaign', action: 'campaign.review_rescheduled' },
} as const

export async function reschedule(form: FormData) {
  await run(back(form), 'write', async ({ db }) => {
    const target = MOVABLE[text(form, 'kind') as keyof typeof MOVABLE]
    const id = text(form, 'id')
    const day = date(form, 'day')
    if (!target || !UUID.test(id)) throw new MarketingError('That date cannot be moved from the calendar.')
    if (!day) throw new MarketingError('Choose the new date.')
    const rows = await must<{ id: string; client_id: string | null }[] | null>(db.from(target.table).update({ [target.column]: day }).eq('id', id).select('id, client_id'), 'reschedule')
    if (!rows?.length) throw new MarketingError('That record was not found.')
    await log(db, target.action, { type: target.entity, id, clientId: rows[0].client_id }, { to: day })
    return { ok: 'Date moved.' }
  })
}

/** An event is a task of kind 'event': a date with a title, on the same table and with the same history as any other task. */
export async function addEvent(form: FormData) {
  await run(back(form), 'write', async ({ db, session }) => {
    const title = text(form, 'title').slice(0, 200)
    const day = date(form, 'day')
    if (!title) throw new MarketingError('Give the event a title.')
    if (!day) throw new MarketingError('Choose the date of the event.')
    const clientId = nullable(form, 'client_id')
    if (clientId && !UUID.test(clientId)) throw new MarketingError('Choose a client from the list.')
    const category = oneOf(TASK_CATEGORIES, text(form, 'category')) ?? 'meeting'
    const created = await must<{ id: string }>(db.from('mkt_tasks').insert({
      title, kind: 'event', category, due_date: day, client_id: clientId, assignee_id: session.id, recurrence: oneOf(RECURRENCES, text(form, 'recurrence')),
    }).select('id').single(), 'event')
    await log(db, 'task.created', { type: 'task', id: created.id, clientId }, { category, kind: 'event' })
    return { ok: 'Event added. It can be edited in Tasks like any other task.' }
  })
}
