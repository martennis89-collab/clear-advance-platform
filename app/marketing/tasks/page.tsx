import Link from 'next/link'
import type { ReactNode } from 'react'
import { OpsSelectAll } from '@/components/marketing/ops-select-all'
import {
  BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, Empty, Fact, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag,
  fmtWhen,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { hrefFor } from '@/lib/marketing/links'
import { list, type Db } from '@/lib/marketing/service'
import type { Activity, Task } from '@/lib/marketing/types'
import { addTaskComment, bulkTasks, clearBlocker, createTask, setTaskStatus, updateTask } from './actions'
import { TaskForm } from './form'
import {
  LINK_KINDS, OPEN_STATUSES, STATUS_LABELS, TASK_CATEGORIES, TASK_KINDS, TASK_PRIORITIES, TASK_STATUSES, TASK_TEMPLATES,
  addDays, byDue, fmtDay, linkedHref, loadStaff, oneOf, query, sofiaToday, title as words, weekStart, type ClientLite,
} from './shared'

export const dynamic = 'force-dynamic'

/**
 * Tasks and approvals.
 *
 * Three views of one table: a list for working through and changing many at
 * once, a board for seeing where things stand, and the approvals queue. The
 * queue only points: an approval is made on the record's own page, where the
 * record can be read and where the database checks who may approve it.
 */

type Query = {
  view?: string; assignee?: string; client?: string; category?: string; status?: string; priority?: string; due?: string; kind?: string
  new?: string; template?: string; task?: string; entity_type?: string; entity_id?: string; error?: string; ok?: string
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BOARD: Task['status'][] = ['todo', 'doing', 'in_review', 'done']
const PRIORITY_TONE = { urgent: 'stop', high: 'wait', normal: 'quiet', low: 'quiet' } as const

/** A web address in a task's details is the "external attachment": shown as a link, opened in a new tab. */
function Linkified({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s<>"]+)/g)
  return (
    <>
      {parts.map((part, i) => (/^https?:\/\//.test(part)
        ? <a key={i} href={part} target="_blank" rel="noopener noreferrer" className={`${LINK} break-all`}>{part}</a>
        : <span key={i}>{part}</span>))}
    </>
  )
}

export default async function TasksPage({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  const today = sofiaToday()
  const view = oneOf(['list', 'board', 'approvals'] as const, q.view) ?? 'list'

  const [clients, staff] = await Promise.all([
    list<ClientLite & { status: string }>(db.from('mkt_clients').select('id, code, name, status').order('name'), 'clients'),
    loadStaff(db, session),
  ])
  const liveClients = clients.filter((c) => c.status !== 'archived')
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const personOf = new Map(staff.map((p) => [p.id, p.label]))
  const who = (id: string | null) => (id ? personOf.get(id) ?? 'Someone no longer on the team' : 'Unassigned')

  // ----------------------------------------------------------------- filters
  const filter = {
    assignee: q.assignee === 'me' || q.assignee === 'none' || (q.assignee && UUID.test(q.assignee)) ? q.assignee : undefined,
    client: clients.find((c) => c.code === q.client)?.code,
    category: oneOf(TASK_CATEGORIES, q.category) ?? undefined,
    status: oneOf([...TASK_STATUSES, 'all'] as const, q.status) ?? undefined,
    priority: oneOf(TASK_PRIORITIES, q.priority) ?? undefined,
    due: oneOf(['overdue', 'today', 'week'] as const, q.due) ?? undefined,
    kind: oneOf(TASK_KINDS, q.kind) ?? undefined,
  }
  const here = (extra: Record<string, string | undefined> = {}) => `/marketing/tasks${query({ view: view === 'list' ? undefined : view, ...filter, ...extra })}`
  const filtered = Object.values(filter).some(Boolean)

  let tasks: Task[] = []
  if (view !== 'approvals') {
    let request = db.from('mkt_tasks').select('*')
    if (filter.assignee === 'me') request = request.eq('assignee_id', session.id)
    else if (filter.assignee === 'none') request = request.is('assignee_id', null)
    else if (filter.assignee) request = request.eq('assignee_id', filter.assignee)
    if (filter.client) request = request.eq('client_id', clients.find((c) => c.code === filter.client)!.id)
    if (filter.category) request = request.eq('category', filter.category)
    if (filter.priority) request = request.eq('priority', filter.priority)
    if (filter.kind) request = request.eq('kind', filter.kind)
    if (filter.due === 'overdue') request = request.lt('due_date', today)
    if (filter.due === 'today') request = request.eq('due_date', today)
    if (filter.due === 'week') request = request.gte('due_date', weekStart(today)).lte('due_date', addDays(weekStart(today), 6))
    if (view === 'board') {
      // Done is a column for seeing what just finished, not an archive.
      request = request.or(`status.in.(${OPEN_STATUSES.join(',')}),and(status.eq.done,completed_at.gte.${addDays(today, -14)})`)
    } else if (filter.status && filter.status !== 'all') request = request.eq('status', filter.status)
    // Overdue means still open; otherwise the list shows open work unless a status is asked for.
    else if (!filter.status) request = request.in('status', OPEN_STATUSES)
    tasks = (await list<Task>(request.order('created_at', { ascending: false }).limit(500), 'tasks')).sort(byDue)
    if (filter.due === 'overdue') tasks = tasks.filter((t) => OPEN_STATUSES.includes(t.status))
  }

  // Whether a task is waiting on an open one. Blockers outside the current filter are fetched by id.
  const known = new Map(tasks.map((t) => [t.id, t as Pick<Task, 'id' | 'title' | 'status'>]))
  const missing = [...new Set(tasks.map((t) => t.blocked_by).filter((id): id is string => Boolean(id) && !known.has(id!)))]
  if (missing.length) for (const b of await list<Pick<Task, 'id' | 'title' | 'status'>>(db.from('mkt_tasks').select('id, title, status').in('id', missing), 'blockers')) known.set(b.id, b)
  const blocker = (t: Pick<Task, 'blocked_by'>) => {
    const b = t.blocked_by ? known.get(t.blocked_by) : null
    return b && OPEN_STATUSES.includes(b.status) ? b : null
  }

  // --------------------------------------------------------- one task, open
  const selected = q.task && UUID.test(q.task) ? (await list<Task>(db.from('mkt_tasks').select('*').eq('id', q.task).limit(1), 'task'))[0] ?? null : null
  const needForm = Boolean(selected) || q.new === '1'
  const [openTasks, assets, comments, history, selectedBlocker] = await Promise.all([
    needForm ? list<Pick<Task, 'id' | 'title'>>(db.from('mkt_tasks').select('id, title').in('status', OPEN_STATUSES).order('created_at', { ascending: false }).limit(200), 'open tasks') : Promise.resolve([]),
    needForm ? list<{ id: string; title: string }>(db.from('mkt_assets').select('id, title').neq('status', 'archived').order('created_at', { ascending: false }).limit(100), 'assets') : Promise.resolve([]),
    selected ? list<{ id: string; body: string; author_id: string | null; created_at: string }>(db.from('mkt_comments').select('id, body, author_id, created_at').eq('entity_type', 'task').eq('entity_id', selected.id).order('created_at'), 'comments') : Promise.resolve([]),
    selected ? list<Activity>(db.from('mkt_activity').select('*').eq('entity_type', 'task').eq('entity_id', selected.id).order('created_at', { ascending: false }).limit(40), 'history') : Promise.resolve([]),
    selected?.blocked_by ? list<Pick<Task, 'id' | 'title' | 'status'>>(db.from('mkt_tasks').select('id, title, status').eq('id', selected.blocked_by).limit(1), 'blocker') : Promise.resolve([]),
  ])
  const waitingOn = selectedBlocker[0] && OPEN_STATUSES.includes(selectedBlocker[0].status) ? selectedBlocker[0] : null
  const selectedLink = selected ? linkedHref(selected.entity_type, selected.entity_id, clients, selected.client_id) : null

  const template = q.new === '1' && q.template ? TASK_TEMPLATES[q.template] : undefined
  const preset: Partial<Task> = {
    title: template?.title, body: template?.body, category: template?.category, priority: template?.priority,
    client_id: clients.find((c) => c.code === q.client)?.id ?? null, assignee_id: session.id,
    entity_type: q.entity_type && UUID.test(q.entity_id ?? '') ? q.entity_type : null, entity_id: q.entity_id && UUID.test(q.entity_id) ? q.entity_id : null,
  }

  const tabs = (
    <nav aria-label="Views" className="-mb-px flex gap-1 overflow-x-auto border-b border-[var(--color-line)]">
      {([['list', 'List'], ['board', 'Board'], ['approvals', 'Approvals']] as const).map(([key, label]) => (
        <Link key={key} href={`/marketing/tasks${query({ view: key === 'list' ? undefined : key, ...(key === 'approvals' ? {} : filter) })}`} aria-current={key === view ? 'page' : undefined}
          className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${key === view ? 'border-[var(--color-accent)] font-medium text-[var(--color-ink)]' : 'border-transparent text-[var(--color-muted)] hover:text-[var(--color-ink)]'}`}>
          {label}
        </Link>
      ))}
    </nav>
  )

  const due = (t: Task): ReactNode => {
    if (!t.due_date) return <span className="text-[var(--color-muted)]">—</span>
    const late = t.due_date < today && OPEN_STATUSES.includes(t.status)
    return <span className={late ? 'text-red-800' : undefined}>{fmtDay(t.due_date)}{late ? ' · overdue' : t.due_date === today ? ' · today' : ''}</span>
  }
  const move = (t: Task, status: Task['status'], label: string) => (
    <form action={setTaskStatus}>
      <input type="hidden" name="back" value={here()} />
      <input type="hidden" name="id" value={t.id} />
      <input type="hidden" name="status" value={status} />
      <button type="submit" className={BUTTON_SMALL} aria-label={`Move "${t.title}" to ${STATUS_LABELS[status]}`}>{label}</button>
    </form>
  )

  return (
    <>
      <PageHeader
        title="Tasks & approvals"
        lead="Work to do, where it stands, and everything waiting for someone's decision."
        crumbs={[['Command Centre', '/marketing']]}
        actions={<><Link href="/marketing/review" className={BUTTON_SMALL}>Review queue</Link>{can('write') ? <Link href={here({ new: '1' })} className={BUTTON_PRIMARY}>New task</Link> : null}</>}
      />
      <Notice error={q.error} ok={q.ok} />

      {q.new === '1' && can('write') ? (
        <Panel title="New task" actions={<Link href={here()} className={BUTTON_SMALL}>Close</Link>}>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[var(--color-muted)]">Start from a template:</span>
            {Object.entries(TASK_TEMPLATES).map(([key, t]) => (
              <Link key={key} href={here({ new: '1', template: key, entity_type: q.entity_type, entity_id: q.entity_id })} aria-current={q.template === key ? 'true' : undefined}
                className={`rounded border px-2 py-1 ${q.template === key ? 'border-[var(--color-accent)] font-medium' : 'border-[var(--color-line)] hover:border-[var(--color-ink)]'}`}>
                {t.label}
              </Link>
            ))}
            {template ? <Link href={here({ new: '1' })} className={LINK}>Blank</Link> : null}
          </div>
          {/* Keyed by template so choosing another one replaces what the fields start with. */}
          <TaskForm key={q.template ?? 'blank'} action={createTask} back={here()} submit="Create task" task={preset} clients={liveClients} staff={staff} blockers={openTasks} assets={assets}
            linkedLabel={preset.entity_type ? LINK_KINDS[preset.entity_type] ?? words(preset.entity_type) : null} />
        </Panel>
      ) : null}

      {q.task && !selected ? <Notice error="That task was not found. It may have been removed." /> : null}
      {selected ? (
        <Panel
          id="task" title={selected.title}
          note={`${words(selected.kind)} · ${words(selected.category)} · created ${fmtWhen(selected.created_at)}${selected.completed_at ? ` · completed ${fmtWhen(selected.completed_at)}` : ''}`}
          actions={<Link href={here()} className={BUTTON_SMALL}>Close</Link>}
        >
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusTag status={selected.status} />
              <Tag tone={PRIORITY_TONE[selected.priority]}>Priority: {selected.priority}</Tag>
              {selected.recurrence ? <Tag>Repeats {selected.recurrence}</Tag> : null}
              {waitingOn ? <Tag tone="stop">Blocked</Tag> : null}
            </div>

            {waitingOn ? (
              <div className="flex flex-wrap items-center gap-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <span>Blocked by <Link href={here({ task: waitingOn.id })} className={LINK}>{waitingOn.title}</Link>, which is {STATUS_LABELS[waitingOn.status].toLowerCase()}. This task cannot be started until that one is done or cancelled.</span>
                {can('write') ? (
                  <form action={clearBlocker}>
                    <input type="hidden" name="back" value={here({ task: selected.id })} />
                    <input type="hidden" name="id" value={selected.id} />
                    <button type="submit" className={BUTTON_SMALL}>Remove dependency</button>
                  </form>
                ) : null}
              </div>
            ) : selectedBlocker[0] ? (
              <p className="text-xs text-[var(--color-muted)]">Was waiting on <Link href={here({ task: selectedBlocker[0].id })} className={LINK}>{selectedBlocker[0].title}</Link>, which is {STATUS_LABELS[selectedBlocker[0].status].toLowerCase()}.</p>
            ) : null}

            <dl className={GRID2}>
              <Fact label="Details">{selected.body ? <Linkified text={selected.body} /> : null}</Fact>
              <div className="flex flex-col gap-3">
                <Fact label="Client">{selected.client_id && clientOf.get(selected.client_id) ? <Link href={hrefFor('client', selected.client_id, clientOf.get(selected.client_id)!.code)} className={LINK}>{clientOf.get(selected.client_id)!.name}</Link> : 'Agency work'}</Fact>
                <Fact label="Assignee">{who(selected.assignee_id)}</Fact>
                <Fact label="Due">{due(selected)}</Fact>
                <Fact label="Linked record">
                  {selected.entity_type
                    ? selectedLink ? <Link href={selectedLink} className={LINK}>Open the {(LINK_KINDS[selected.entity_type] ?? words(selected.entity_type)).toLowerCase()}</Link> : LINK_KINDS[selected.entity_type] ?? words(selected.entity_type)
                    : null}
                </Fact>
              </div>
            </dl>
            <p className="text-xs text-[var(--color-muted)]">Files are not attached to tasks. They live in the <Link href="/marketing/library" className={LINK}>Creative Library</Link>; link the asset to this task, or put a web address in the details.</p>

            {can('write') ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-[var(--color-muted)]">Move to</span>
                {TASK_STATUSES.filter((s) => s !== selected.status).map((s) => (
                  <form key={s} action={setTaskStatus}>
                    <input type="hidden" name="back" value={here({ task: selected.id })} />
                    <input type="hidden" name="id" value={selected.id} />
                    <input type="hidden" name="status" value={s} />
                    <button type="submit" disabled={Boolean(waitingOn) && ['doing', 'in_review', 'done'].includes(s)} className={`${s === 'cancelled' ? BUTTON_DANGER : BUTTON_SMALL} disabled:cursor-not-allowed disabled:opacity-50`}>{STATUS_LABELS[s]}</button>
                  </form>
                ))}
              </div>
            ) : null}

            {can('write') ? (
              <details className="rounded border border-[var(--color-line)]">
                <summary className="cursor-pointer px-3 py-2 text-sm">Edit task</summary>
                <div className="border-t border-[var(--color-line)] p-3">
                  <TaskForm action={updateTask} back={here({ task: selected.id })} submit="Save task" task={selected} clients={liveClients} staff={staff}
                    blockers={openTasks.filter((t) => t.id !== selected.id)} assets={assets}
                    linkedLabel={selected.entity_type ? LINK_KINDS[selected.entity_type] ?? words(selected.entity_type) : null} />
                </div>
              </details>
            ) : null}

            <div>
              <h3 className="text-sm font-medium">Comments</h3>
              {comments.length ? (
                <ul className="mt-2 flex flex-col gap-2">
                  {comments.map((c) => (
                    <li key={c.id} className="rounded border border-[var(--color-line)] px-3 py-2 text-sm">
                      <p className="text-xs text-[var(--color-muted)]">{c.author_id === session.id ? 'You' : who(c.author_id)} · {fmtWhen(c.created_at)}</p>
                      <p className="mt-1 whitespace-pre-wrap break-words"><Linkified text={c.body} /></p>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-sm text-[var(--color-muted)]">No comments yet.</p>}
              {can('write') ? (
                <form action={addTaskComment} className="mt-3 flex flex-col gap-2">
                  <input type="hidden" name="back" value={here({ task: selected.id })} />
                  <input type="hidden" name="id" value={selected.id} />
                  <Field label="Add a comment" hint="Write @ and a colleague's name, e-mail or role (for example @producer) to notify them.">
                    <textarea name="body" required maxLength={4000} className={TEXTAREA} />
                  </Field>
                  <div><button type="submit" className={BUTTON}>Comment</button></div>
                </form>
              ) : null}
            </div>

            <details>
              <summary className="cursor-pointer text-sm font-medium">History ({history.length})</summary>
              {history.length ? (
                <ul className="mt-2 flex flex-col gap-1 text-sm">
                  {history.map((a) => (
                    <li key={a.id} className="flex flex-wrap gap-x-2">
                      <span className="w-28 shrink-0 text-xs tabular-nums text-[var(--color-muted)]">{fmtWhen(a.created_at)}</span>
                      <span>
                        {a.actor_kind === 'user' ? (a.actor_id === session.id ? 'You' : who(a.actor_id)) : words(a.actor_kind)}: {a.action.replaceAll('.', ' ').replaceAll('_', ' ')}
                        {Array.isArray(a.detail?.changed) && a.detail.changed.length ? <span className="text-[var(--color-muted)]"> ({(a.detail.changed as string[]).map((c) => c.replaceAll('_', ' ')).join(', ')})</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-sm text-[var(--color-muted)]">Nothing recorded for this task.</p>}
            </details>
          </div>
        </Panel>
      ) : null}

      {tabs}

      {view !== 'approvals' ? (
        <form method="get" className="flex flex-wrap items-end gap-2 text-sm">
          {view !== 'list' ? <input type="hidden" name="view" value={view} /> : null}
          <Field label="Assignee">
            <select name="assignee" defaultValue={filter.assignee ?? ''} className={INPUT}>
              <option value="">Anyone</option>
              <option value="me">Me</option>
              <option value="none">Unassigned</option>
              {staff.filter((p) => p.id !== session.id).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </Field>
          <Field label="Client">
            <select name="client" defaultValue={filter.client ?? ''} className={INPUT}>
              <option value="">All clients</option>
              {liveClients.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Category">
            <select name="category" defaultValue={filter.category ?? ''} className={INPUT}>
              <option value="">Any category</option>
              {TASK_CATEGORIES.map((c) => <option key={c} value={c}>{words(c)}</option>)}
            </select>
          </Field>
          {view === 'list' ? (
            <Field label="Status">
              <select name="status" defaultValue={filter.status ?? ''} className={INPUT}>
                <option value="">Open</option>
                {TASK_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
                <option value="all">All</option>
              </select>
            </Field>
          ) : null}
          <Field label="Priority">
            <select name="priority" defaultValue={filter.priority ?? ''} className={INPUT}>
              <option value="">Any priority</option>
              {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{words(p)}</option>)}
            </select>
          </Field>
          <Field label="Due">
            <select name="due" defaultValue={filter.due ?? ''} className={INPUT}>
              <option value="">Any time</option>
              <option value="overdue">Overdue</option>
              <option value="today">Today</option>
              <option value="week">This week</option>
            </select>
          </Field>
          <Field label="Kind">
            <select name="kind" defaultValue={filter.kind ?? ''} className={INPUT}>
              <option value="">Any kind</option>
              {TASK_KINDS.map((k) => <option key={k} value={k}>{words(k)}</option>)}
            </select>
          </Field>
          <button type="submit" className={BUTTON}>Filter</button>
          {filtered ? <Link href={`/marketing/tasks${query({ view: view === 'list' ? undefined : view })}`} className={`${LINK} pb-2 text-xs`}>Clear</Link> : null}
        </form>
      ) : null}

      {view === 'list' ? (
        tasks.length ? (
          <form action={bulkTasks} className="flex flex-col gap-3">
            <input type="hidden" name="back" value={here()} />
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead>
                  <tr>
                    <th className={TH}>{can('write') ? <OpsSelectAll name="ids" /> : null}</th>
                    <th className={TH}>Task</th><th className={TH}>Status</th><th className={TH}>Due</th><th className={TH}>Assignee</th><th className={TH}>Client</th><th className={TH}>Category</th><th className={TH}>Priority</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t) => (
                    <tr key={t.id} className={t.id === selected?.id ? 'bg-[var(--color-page)]' : undefined}>
                      <td className={TD}>{can('write') ? <input type="checkbox" name="ids" value={t.id} aria-label={`Select "${t.title}"`} /> : null}</td>
                      <td className={`${TD} min-w-56`}>
                        <Link href={`${here({ task: t.id })}#task`} className={LINK}>{t.title}</Link>
                        <span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
                          {t.kind !== 'task' ? <Tag>{words(t.kind)}</Tag> : null}
                          {t.recurrence ? <Tag>Repeats {t.recurrence}</Tag> : null}
                          {blocker(t) ? <Tag tone="stop" title={`Blocked by "${blocker(t)!.title}"`}>Blocked</Tag> : null}
                        </span>
                      </td>
                      <td className={TD}><StatusTag status={t.status} /></td>
                      <td className={`${TD} whitespace-nowrap`}>{due(t)}</td>
                      <td className={TD}>{who(t.assignee_id)}</td>
                      <td className={TD}>{t.client_id ? clientOf.get(t.client_id)?.name ?? '—' : <span className="text-[var(--color-muted)]">Agency</span>}</td>
                      <td className={TD}>{words(t.category)}</td>
                      <td className={TD}><Tag tone={PRIORITY_TONE[t.priority]}>{words(t.priority)}</Tag></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {tasks.length === 500 ? <p className="text-xs text-[var(--color-muted)]">Showing the 500 most recently created tasks that match. Narrow the filters to see others.</p> : null}
            {can('write') ? (
              <fieldset className="flex flex-wrap items-end gap-x-4 gap-y-2 rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2.5 text-sm">
                <legend className="px-1 text-xs text-[var(--color-muted)]">With the ticked tasks</legend>
                <button type="submit" name="op" value="done" className={BUTTON_SMALL}>Mark done</button>
                <span className="flex items-end gap-1">
                  <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">Assignee
                    <select name="bulk_assignee" defaultValue="" className={`${INPUT} py-1`}>
                      <option value="">Unassigned</option>
                      {staff.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                  </label>
                  <button type="submit" name="op" value="assign" className={BUTTON_SMALL}>Set assignee</button>
                </span>
                <span className="flex items-end gap-1">
                  <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">Due date
                    <input type="date" name="bulk_due" className={`${INPUT} py-1`} />
                  </label>
                  <button type="submit" name="op" value="due" className={BUTTON_SMALL}>Set due date</button>
                </span>
                <span className="flex items-end gap-1">
                  <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">Priority
                    <select name="bulk_priority" defaultValue="normal" className={`${INPUT} py-1`}>
                      {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{words(p)}</option>)}
                    </select>
                  </label>
                  <button type="submit" name="op" value="priority" className={BUTTON_SMALL}>Set priority</button>
                </span>
                <button type="submit" name="op" value="cancel" className={BUTTON_DANGER}>Cancel tasks</button>
              </fieldset>
            ) : null}
          </form>
        ) : (
          <Empty action={can('write') ? <Link href={here({ new: '1' })} className={BUTTON_PRIMARY}>New task</Link> : undefined}>
            {filtered ? 'No task matches these filters.' : 'No open tasks. A task is a piece of work with an owner and, usually, a date; opportunities and the weekly rhythm create them too.'}
          </Empty>
        )
      ) : null}

      {view === 'board' ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {BOARD.map((status, column) => {
            const cards = tasks.filter((t) => t.status === status)
            return (
              <section key={status} aria-label={STATUS_LABELS[status]} className="flex flex-col gap-2 rounded border border-[var(--color-line)] bg-[var(--color-page)] p-2">
                <h2 className="flex items-baseline justify-between px-1 text-sm font-medium">
                  {STATUS_LABELS[status]} <span className="text-xs font-normal text-[var(--color-muted)]">{cards.length}{status === 'done' ? ' · last 14 days' : ''}</span>
                </h2>
                {cards.length ? cards.map((t) => (
                  <article key={t.id} className="flex flex-col gap-1.5 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-2.5 text-sm">
                    <Link href={`${here({ task: t.id })}#task`} className={`${LINK} break-words`}>{t.title}</Link>
                    <p className="text-xs text-[var(--color-muted)]">
                      {[t.client_id ? clientOf.get(t.client_id)?.name : null, who(t.assignee_id)].filter(Boolean).join(' · ')}
                    </p>
                    <div className="flex flex-wrap items-center gap-1 text-xs">
                      {t.due_date ? due(t) : null}
                      {t.priority === 'urgent' || t.priority === 'high' ? <Tag tone={PRIORITY_TONE[t.priority]}>{words(t.priority)}</Tag> : null}
                      {blocker(t) ? <Tag tone="stop" title={`Blocked by "${blocker(t)!.title}"`}>Blocked</Tag> : null}
                    </div>
                    {can('write') ? (
                      <div className="flex flex-wrap gap-1">
                        {column > 0 ? move(t, BOARD[column - 1], `← ${STATUS_LABELS[BOARD[column - 1]]}`) : null}
                        {column < BOARD.length - 1 && !blocker(t) ? move(t, BOARD[column + 1], `${STATUS_LABELS[BOARD[column + 1]]} →`) : null}
                      </div>
                    ) : null}
                  </article>
                )) : <p className="px-1 py-3 text-xs text-[var(--color-muted)]">Nothing here.</p>}
              </section>
            )
          })}
        </div>
      ) : null}

      {view === 'approvals' ? <Approvals db={db} clients={clients} /> : null}
    </>
  )
}

/**
 * Everything in the system waiting for an approval decision. Each line opens
 * the record, where the decision is made.
 */
async function Approvals({ db, clients }: { db: Db; clients: ClientLite[] }) {
  type Row = { id: string; title?: string; name?: string; code?: string | null; client_id?: string | null; updated_at?: string; created_at?: string }
  const [assets, briefs, offers, campaigns, reports, knowledge, learnings] = await Promise.all([
    list<Row>(db.from('mkt_assets').select('id, title, client_id, updated_at').eq('status', 'in_review').order('updated_at'), 'assets'),
    list<Row>(db.from('mkt_briefs').select('id, title, code, client_id, updated_at').eq('status', 'in_review').order('updated_at'), 'briefs'),
    list<Row>(db.from('mkt_offers').select('id, title, client_id, updated_at').eq('status', 'in_review').order('updated_at'), 'offers'),
    list<Row>(db.from('mkt_campaigns').select('id, name, client_id, updated_at').eq('status', 'awaiting_approval').order('updated_at'), 'campaigns'),
    list<Row>(db.from('mkt_reports').select('id, title, client_id, updated_at').eq('status', 'in_review').order('updated_at'), 'reports'),
    list<Row>(db.from('mkt_knowledge').select('id, title, code, updated_at').eq('status', 'in_review').order('updated_at'), 'knowledge'),
    list<Row>(db.from('mkt_learnings').select('id, title, client_id, created_at').eq('status', 'proposed').order('created_at'), 'learnings'),
  ])
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const groups: { label: string; kind: string; needs: string; rows: Row[] }[] = [
    { label: 'Creatives', kind: 'asset', needs: 'Approve or request a revision', rows: assets },
    { label: 'Briefs', kind: 'brief', needs: 'Approve before production starts', rows: briefs },
    { label: 'Offers', kind: 'offer', needs: 'Approve before it is used in a brief', rows: offers },
    { label: 'Campaign plans', kind: 'campaign', needs: 'Approve before launch', rows: campaigns },
    { label: 'Reports', kind: 'report', needs: 'Approve before it goes to the client', rows: reports },
    { label: 'Master knowledge', kind: 'knowledge', needs: 'Approve into the master library', rows: knowledge },
    { label: 'Learnings', kind: 'learning', needs: 'Proposed for promotion to master knowledge', rows: learnings },
  ]
  const total = groups.reduce((n, g) => n + g.rows.length, 0)
  if (!total) {
    return <Empty>Nothing is waiting for approval. Creatives, briefs, offers, campaign plans, reports, knowledge and proposed learnings appear here when someone sends them for review.</Empty>
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-[var(--color-muted)]">{total} waiting, oldest first. This is the queue: open a record to read it and decide there.</p>
      <div className={TABLE_WRAP}>
        <table className={TABLE}>
          <thead><tr><th className={TH}>Kind</th><th className={TH}>Record</th><th className={TH}>Client</th><th className={TH}>What is needed</th><th className={TH}>Waiting since</th></tr></thead>
          <tbody>
            {groups.flatMap((g) => g.rows.map((r) => {
              const client = r.client_id ? clientOf.get(r.client_id) : null
              const href = linkedHref(g.kind, r.id, clients, r.client_id) ?? '/marketing'
              return (
                <tr key={`${g.kind}-${r.id}`}>
                  <td className={TD}><Tag tone="wait">{g.label}</Tag></td>
                  <td className={`${TD} min-w-56`}><Link href={href} className={LINK}>{r.code ? `${r.code} ` : ''}{r.title ?? r.name}</Link></td>
                  <td className={TD}>{client?.name ?? <span className="text-[var(--color-muted)]">Master</span>}</td>
                  <td className={`${TD} text-[var(--color-muted)]`}>{g.needs}</td>
                  <td className={`${TD} whitespace-nowrap`}>{fmtWhen(r.updated_at ?? r.created_at)}</td>
                </tr>
              )
            }))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
