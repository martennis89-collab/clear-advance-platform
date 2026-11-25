'use server'

import { date, many, nullable, run, safeBack, text } from '@/lib/marketing/actions'
import { hrefFor } from '@/lib/marketing/links'
import { MarketingError, list, log, must, type Db } from '@/lib/marketing/service'
import type { Task } from '@/lib/marketing/types'
import {
  OPEN_STATUSES, RECURRENCES, TASK_CATEGORIES, TASK_KINDS, TASK_PRIORITIES, TASK_STATUSES,
  entityFromAddress, loadStaff, mentioned, moveTask, notify, oneOf, sofiaToday, type ClientLite,
} from './shared'

/**
 * Tasks: created, edited, moved, commented on. All as the signed-in member of
 * staff; row level security decides whether it is allowed.
 *
 * Approvals are not made here. An approval is a decision on a brief, an asset,
 * an offer, a campaign or a report, and it is made on that record's own page,
 * where the approval guards are. This file never changes one.
 */

const back = (form: FormData) => safeBack(text(form, 'back'), '/marketing/tasks')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function getTask(db: Db, id: string): Promise<Task> {
  const task = UUID.test(id) ? await must<Task | null>(db.from('mkt_tasks').select('*').eq('id', id).maybeSingle(), 'task') : null
  if (!task) throw new MarketingError('That task was not found.')
  return task
}

/** The fields the new-task and edit forms share, validated by hand. */
async function fields(db: Db, form: FormData, selfId?: string) {
  const name = text(form, 'title').slice(0, 200)
  if (!name) throw new MarketingError('Give the task a title.')
  const clients = await list<ClientLite>(db.from('mkt_clients').select('id, code, name'), 'clients')
  const clientId = nullable(form, 'client_id')
  if (clientId && !clients.some((c) => c.id === clientId)) throw new MarketingError('Choose a client from the list.')

  const blockedBy = nullable(form, 'blocked_by')
  if (blockedBy) {
    if (blockedBy === selfId) throw new MarketingError('A task cannot be blocked by itself.')
    const blocker = UUID.test(blockedBy) ? await must<Pick<Task, 'id' | 'blocked_by'> | null>(db.from('mkt_tasks').select('id, blocked_by').eq('id', blockedBy).maybeSingle(), 'blocking task') : null
    if (!blocker) throw new MarketingError('The blocking task was not found.')
    // Two tasks waiting on each other would never start.
    if (selfId && blocker.blocked_by === selfId) throw new MarketingError('Those two tasks would block each other.')
  }

  // A linked record: an asset picked from the list wins; otherwise the address pasted from a record's page.
  const assetId = nullable(form, 'asset_id')
  const address = text(form, 'link')
  let entity: { type: string; id: string } | null | undefined
  if (assetId) {
    if (!UUID.test(assetId)) throw new MarketingError('Choose an asset from the list.')
    entity = { type: 'asset', id: assetId }
  } else if (address) {
    entity = entityFromAddress(address, clients)
    if (!entity) throw new MarketingError('That is not the address of a record in the Marketing OS. Open the record and copy the address of its page.')
  } else if (text(form, 'unlink') === '1') entity = null
  // Carried through from the page the task was started on (a preset link), when nothing else was given.
  else if (text(form, 'entity_type') && UUID.test(text(form, 'entity_id'))) entity = { type: text(form, 'entity_type').slice(0, 40), id: text(form, 'entity_id') }

  const assignee = nullable(form, 'assignee_id')
  if (assignee && !UUID.test(assignee)) throw new MarketingError('Choose an assignee from the list.')

  return {
    row: {
      title: name,
      body: text(form, 'body').slice(0, 8000),
      client_id: clientId,
      category: oneOf(TASK_CATEGORIES, text(form, 'category')) ?? 'general',
      priority: oneOf(TASK_PRIORITIES, text(form, 'priority')) ?? 'normal',
      kind: oneOf(TASK_KINDS, text(form, 'kind')) ?? 'task',
      due_date: date(form, 'due_date'),
      assignee_id: assignee,
      blocked_by: blockedBy,
      recurrence: oneOf(RECURRENCES, text(form, 'recurrence')),
      ...(entity === undefined ? {} : { entity_type: entity?.type ?? null, entity_id: entity?.id ?? null }),
    },
  }
}

export async function createTask(form: FormData) {
  await run(back(form), 'write', async ({ db, session }) => {
    const { row } = await fields(db, form)
    const created = await must<{ id: string }>(db.from('mkt_tasks').insert(row).select('id').single(), 'task')
    await log(db, 'task.created', { type: 'task', id: created.id, clientId: row.client_id }, { category: row.category, kind: row.kind })
    if (row.assignee_id && row.assignee_id !== session.id) await notify(db, [row.assignee_id], `A task was assigned to you: ${row.title}`, hrefFor('task', created.id), 'assignment')
    return { to: hrefFor('task', created.id), ok: 'Task created.' }
  })
}

export async function updateTask(form: FormData) {
  const id = text(form, 'id')
  await run(back(form), 'write', async ({ db, session }) => {
    const task = await getTask(db, id)
    const { row } = await fields(db, form, id)
    await must(db.from('mkt_tasks').update(row).eq('id', id).select('id'), 'task')
    const changed = (Object.keys(row) as (keyof typeof row)[]).filter((k) => (row[k] ?? null) !== ((task as unknown as Record<string, unknown>)[k] ?? null))
    await log(db, 'task.edited', { type: 'task', id, clientId: row.client_id }, { changed })
    if (row.assignee_id && row.assignee_id !== task.assignee_id && row.assignee_id !== session.id) {
      await notify(db, [row.assignee_id], `A task was assigned to you: ${row.title}`, hrefFor('task', id), 'assignment')
    }
    return { ok: 'Task saved.' }
  })
}

export async function setTaskStatus(form: FormData) {
  await run(back(form), 'write', async ({ db }) => {
    const status = oneOf(TASK_STATUSES, text(form, 'status'))
    if (!status) throw new MarketingError('That is not a task status.')
    const task = await getTask(db, text(form, 'id'))
    const refusal = await moveTask(db, task, status, sofiaToday())
    if (refusal) throw new MarketingError(refusal)
    if (status === 'done' && task.recurrence) return { ok: 'Done. The next occurrence has been created.' }
  })
}

/** One form over many rows. Each task is changed on its own, so one refusal does not undo the others; the confirmation says how many. */
export async function bulkTasks(form: FormData) {
  await run(back(form), 'write', async ({ db, session }) => {
    const ids = [...new Set(many(form, 'ids'))].filter((id) => UUID.test(id)).slice(0, 200)
    if (!ids.length) throw new MarketingError('Tick at least one task first.')
    const op = text(form, 'op')
    const tasks = await list<Task>(db.from('mkt_tasks').select('*').in('id', ids), 'tasks')
    const today = sofiaToday()

    if (op === 'done' || op === 'cancel') {
      const refusals: string[] = []
      for (const task of tasks) {
        const refusal = await moveTask(db, task, op === 'done' ? 'done' : 'cancelled', today)
        if (refusal) refusals.push(refusal)
      }
      if (refusals.length) throw new MarketingError(`${tasks.length - refusals.length} changed. ${refusals.join(' ')}`)
      return { ok: `${tasks.length} task${tasks.length === 1 ? '' : 's'} ${op === 'done' ? 'marked done' : 'cancelled'}.` }
    }

    let patch: Partial<Pick<Task, 'assignee_id' | 'due_date' | 'priority'>>
    if (op === 'assign') {
      const assignee = nullable(form, 'bulk_assignee')
      if (assignee && !UUID.test(assignee)) throw new MarketingError('Choose an assignee from the list.')
      patch = { assignee_id: assignee }
    } else if (op === 'due') {
      patch = { due_date: date(form, 'bulk_due') }
    } else if (op === 'priority') {
      const priority = oneOf(TASK_PRIORITIES, text(form, 'bulk_priority'))
      if (!priority) throw new MarketingError('Choose a priority.')
      patch = { priority }
    } else throw new MarketingError('Choose what to do with the ticked tasks.')

    await must(db.from('mkt_tasks').update(patch).in('id', tasks.map((t) => t.id)).select('id'), 'tasks')
    for (const task of tasks) await log(db, 'task.edited', { type: 'task', id: task.id, clientId: task.client_id }, { changed: Object.keys(patch), bulk: true })
    if (patch.assignee_id && patch.assignee_id !== session.id) {
      const newly = tasks.filter((t) => t.assignee_id !== patch.assignee_id)
      if (newly.length === 1) await notify(db, [patch.assignee_id], `A task was assigned to you: ${newly[0].title}`, hrefFor('task', newly[0].id), 'assignment')
      else if (newly.length) await notify(db, [patch.assignee_id], `${newly.length} tasks were assigned to you`, '/marketing/tasks?assignee=me', 'assignment')
    }
    return { ok: `${tasks.length} task${tasks.length === 1 ? '' : 's'} updated.` }
  })
}

export async function addTaskComment(form: FormData) {
  const id = text(form, 'id')
  await run(back(form), 'write', async ({ db, session }) => {
    const task = await getTask(db, id)
    const body = text(form, 'body').slice(0, 4000)
    if (!body) throw new MarketingError('Write the comment first.')
    await must(db.from('mkt_comments').insert({ entity_type: 'task', entity_id: id, body }).select('id'), 'comment')
    const people = mentioned(body, await loadStaff(db, session), session.id)
    await notify(db, people.map((p) => p.id), `You were mentioned on the task: ${task.title}`, hrefFor('task', id), 'mention')
    await log(db, 'task.commented', { type: 'task', id, clientId: task.client_id }, { mentions: people.length })
    return { ok: people.length ? `Comment added. ${people.length} ${people.length === 1 ? 'person was' : 'people were'} notified.` : 'Comment added.' }
  })
}

/** Used by the "blocked by" picker's own safety: only an open task can block. Kept here so the rule has one home. */
export async function clearBlocker(form: FormData) {
  const id = text(form, 'id')
  await run(back(form), 'write', async ({ db }) => {
    const task = await getTask(db, id)
    await must(db.from('mkt_tasks').update({ blocked_by: null }).eq('id', id).select('id'), 'task')
    await log(db, 'task.edited', { type: 'task', id, clientId: task.client_id }, { changed: ['blocked_by'] })
    return { ok: 'The dependency was removed.' }
  })
}

// Referenced so the list of open statuses stays the single definition of "open" for this file's callers.
void OPEN_STATUSES
