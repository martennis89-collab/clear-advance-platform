import Link from 'next/link'
import { BUTTON, BUTTON_PRIMARY, BUTTON_SMALL, Empty, Field, GRID2, INPUT, LINK, Notice, PageHeader, Tag } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import { DAY_NAMES, RECURRENCES, TASK_CATEGORIES, addDays, addMonths, fmtDay, isDay, loadStaff, monthStart, oneOf, query, sofiaToday, title as words, weekStart, type ClientLite } from '../tasks/shared'
import { addEvent, reschedule } from './actions'
import { gatherEvents, type CalendarEvent } from './events'

export const dynamic = 'force-dynamic'

/**
 * The unified calendar. Every entry is a date that lives on another record
 * (see events.ts); this page draws them and lets the movable ones be moved.
 * All dates are calendar dates, and "today" is today in Sofia.
 */

type Query = { view?: string; date?: string; client?: string; owner?: string; error?: string; ok?: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  const today = sofiaToday()
  const view = oneOf(['month', 'week', 'agenda'] as const, q.view) ?? 'month'
  const anchor = isDay(q.date) ? q.date : today

  const [clients, staff] = await Promise.all([
    list<ClientLite & { status: string }>(db.from('mkt_clients').select('id, code, name, status').order('name'), 'clients'),
    loadStaff(db, session),
  ])
  const client = clients.find((c) => c.code === q.client) ?? null
  const owner = q.owner === 'me' ? session.id : q.owner && UUID.test(q.owner) ? q.owner : null
  const clientOf = new Map(clients.map((c) => [c.id, c.name]))

  // The window each view shows, and how far "previous" and "next" step.
  const first = monthStart(anchor)
  const range = view === 'month'
    ? { from: weekStart(first), to: addDays(weekStart(addDays(addMonths(first, 1), -1)), 6), prev: addMonths(first, -1), next: addMonths(first, 1) }
    : view === 'week'
      ? { from: weekStart(anchor), to: addDays(weekStart(anchor), 6), prev: addDays(anchor, -7), next: addDays(anchor, 7) }
      : { from: anchor, to: addDays(anchor, 29), prev: addDays(anchor, -30), next: addDays(anchor, 30) }
  const events = await gatherEvents(db, { from: range.from, to: range.to, clientId: client?.id, ownerId: owner })
  const byDay = new Map<string, CalendarEvent[]>()
  for (const e of events) byDay.set(e.day, [...(byDay.get(e.day) ?? []), e])
  const days: string[] = []
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) days.push(d)

  const filters = { client: client?.code, owner: q.owner === 'me' ? 'me' : owner ?? undefined }
  const here = (extra: Record<string, string | undefined> = {}) => `/marketing/calendar${query({ view: view === 'month' ? undefined : view, date: anchor === today ? undefined : anchor, ...filters, ...extra })}`
  const heading = view === 'month'
    ? new Date(`${first}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    : `${fmtDay(range.from)} – ${fmtDay(range.to)} ${range.to.slice(0, 4)}`

  const Entry = ({ e, dense }: { e: CalendarEvent; dense?: boolean }) => (
    <li className={`flex flex-col gap-0.5 ${dense ? 'text-xs leading-4' : 'text-sm'}`}>
      <span className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        {dense ? <span className="text-[10px] uppercase tracking-wide text-[var(--color-muted)]">{e.label}</span> : <Tag tone={e.done ? 'good' : 'quiet'}>{e.label}{e.done ? ' · done' : ''}</Tag>}
        <Link href={e.href} className={`${LINK} min-w-0 break-words ${e.done ? 'text-[var(--color-muted)] line-through' : ''}`}>{e.title}</Link>
        {dense && e.done ? <span className="sr-only">(done)</span> : null}
        {!dense && e.clientId && clientOf.get(e.clientId) ? <span className="text-xs text-[var(--color-muted)]">{clientOf.get(e.clientId)}</span> : null}
        {e.repeats ? <span className="text-[10px] text-[var(--color-muted)]">repeats {e.repeats}</span> : null}
      </span>
      {e.move && can('write') ? (
        <details>
          <summary className="cursor-pointer text-[11px] text-[var(--color-muted)]">Move</summary>
          <form action={reschedule} className="mt-1 flex flex-wrap items-center gap-1">
            <input type="hidden" name="back" value={here()} />
            <input type="hidden" name="kind" value={e.move} />
            <input type="hidden" name="id" value={e.id} />
            <input type="date" name="day" required defaultValue={e.day} aria-label={`New date for ${e.label.toLowerCase()}: ${e.title}`} className={`${INPUT} w-auto max-w-full px-1 py-0.5 text-xs`} />
            <button type="submit" className={BUTTON_SMALL}>Save</button>
          </form>
        </details>
      ) : null}
    </li>
  )

  /** A chronological list of the days that have something on them. Also what the month view becomes on a phone. */
  const Agenda = ({ only }: { only?: (day: string) => boolean }) => {
    const shown = days.filter((d) => byDay.has(d) && (!only || only(d)))
    if (!shown.length) return <Empty>Nothing is dated in this period{client || owner ? ' for these filters' : ''}. Dates come from task due dates, campaign launch and review dates, experiment start and review dates, and report periods.</Empty>
    return (
      <ol className="flex flex-col gap-3">
        {shown.map((d) => (
          <li key={d} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2">
            <h3 className="text-xs font-medium" aria-current={d === today ? 'date' : undefined}>
              {fmtDay(d)}{d === today ? <span className="ml-1 text-[var(--color-accent)]">· today</span> : null}
            </h3>
            <ul className="mt-1.5 flex flex-col gap-1.5">{byDay.get(d)!.map((e) => <Entry key={e.key} e={e} />)}</ul>
          </li>
        ))}
      </ol>
    )
  }

  return (
    <>
      <PageHeader
        title="Calendar"
        lead="Task due dates, launches, reviews, experiment dates and report periods in one place. Each entry opens its record."
        crumbs={[['Command Centre', '/marketing']]}
        actions={<a href={`/marketing/calendar/export.ics${query(filters)}`} className={BUTTON_SMALL}>Export (.ics)</a>}
      />
      <Notice error={q.error} ok={q.ok} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <Link href={here({ date: range.prev })} className={BUTTON_SMALL} aria-label="Previous period">← Previous</Link>
          <Link href={here({ date: undefined })} className={BUTTON_SMALL} aria-current={anchor === today ? 'true' : undefined}>Today</Link>
          <Link href={here({ date: range.next })} className={BUTTON_SMALL} aria-label="Next period">Next →</Link>
          <h2 className="ml-2 text-sm font-medium">{heading}</h2>
        </div>
        <nav aria-label="Calendar view" className="flex gap-1 text-xs">
          {(['month', 'week', 'agenda'] as const).map((v) => (
            <Link key={v} href={`/marketing/calendar${query({ view: v === 'month' ? undefined : v, date: anchor === today ? undefined : anchor, ...filters })}`} aria-current={v === view ? 'page' : undefined}
              className={`rounded border px-2 py-1 ${v === view ? 'border-[var(--color-accent)] font-medium text-[var(--color-ink)]' : 'border-[var(--color-line)] text-[var(--color-muted)] hover:text-[var(--color-ink)]'}`}>
              {v === 'agenda' ? 'Agenda (30 days)' : words(v)}
            </Link>
          ))}
        </nav>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-2 text-sm">
        {view !== 'month' ? <input type="hidden" name="view" value={view} /> : null}
        {anchor !== today ? <input type="hidden" name="date" value={anchor} /> : null}
        <Field label="Client">
          <select name="client" defaultValue={client?.code ?? ''} className={INPUT}>
            <option value="">All clients</option>
            {clients.filter((c) => c.status !== 'archived').map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Owner">
          <select name="owner" defaultValue={filters.owner ?? ''} className={INPUT}>
            <option value="">Anyone</option>
            <option value="me">Me</option>
            {staff.filter((p) => p.id !== session.id).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </Field>
        <button type="submit" className={BUTTON}>Filter</button>
        {client || owner ? <Link href={here({ client: undefined, owner: undefined })} className={`${LINK} pb-2 text-xs`}>Clear</Link> : null}
      </form>
      {owner ? <p className="text-xs text-[var(--color-muted)]">Filtered by owner: tasks by assignee, campaigns and experiments by their owner. Report periods have no owner and are left out.</p> : null}

      {can('write') ? (
        <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">Add event</summary>
          <form action={addEvent} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-4">
            <input type="hidden" name="back" value={here()} />
            <div className={GRID2}>
              <Field label="Title" wide><input name="title" required maxLength={200} className={INPUT} /></Field>
              <Field label="Date"><input type="date" name="day" required defaultValue={anchor} className={INPUT} /></Field>
              <Field label="Client">
                <select name="client_id" defaultValue={client?.id ?? ''} className={INPUT}>
                  <option value="">No client (agency)</option>
                  {clients.filter((c) => c.status !== 'archived').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="Type">
                <select name="category" defaultValue="meeting" className={INPUT}>
                  {TASK_CATEGORIES.map((c) => <option key={c} value={c}>{words(c)}</option>)}
                </select>
              </Field>
              <Field label="Repeats" hint="Shown at its next date. Marking it done in Tasks creates the following one.">
                <select name="recurrence" defaultValue="" className={INPUT}>
                  <option value="">Does not repeat</option>
                  {RECURRENCES.map((r) => <option key={r} value={r}>{words(r)}</option>)}
                </select>
              </Field>
            </div>
            <div><button type="submit" className={BUTTON_PRIMARY}>Add event</button></div>
          </form>
        </details>
      ) : null}

      {view === 'month' ? (
        <>
          <div className="hidden overflow-hidden rounded border border-[var(--color-line)] bg-[var(--color-panel)] sm:block">
            <div className="grid grid-cols-7 border-b border-[var(--color-line)]" aria-hidden>
              {DAY_NAMES.map((d) => <div key={d} className="px-2 py-1.5 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">{d.slice(0, 3)}</div>)}
            </div>
            <ol className="grid grid-cols-7">
              {days.map((d) => {
                const inMonth = d.slice(0, 7) === first.slice(0, 7)
                return (
                  <li key={d} className={`min-h-28 min-w-0 border-b border-r border-[var(--color-line)] p-1.5 [&:nth-child(7n)]:border-r-0 ${inMonth ? '' : 'bg-[var(--color-page)]'}`}>
                    <p aria-current={d === today ? 'date' : undefined}
                      className={`mb-1 inline-block rounded px-1 text-xs tabular-nums ${d === today ? 'bg-[var(--color-accent)] font-medium text-white' : inMonth ? '' : 'text-[var(--color-muted)]'}`}>
                      <span className="sr-only">{fmtDay(d)}{d === today ? ', today' : ''}</span>
                      <span aria-hidden>{Number(d.slice(8))}</span>
                    </p>
                    {byDay.has(d) ? <ul className="flex flex-col gap-1.5">{byDay.get(d)!.map((e) => <Entry key={e.key} e={e} dense />)}</ul> : null}
                  </li>
                )
              })}
            </ol>
          </div>
          <div className="sm:hidden"><Agenda only={(d) => d.slice(0, 7) === first.slice(0, 7)} /></div>
        </>
      ) : null}

      {view === 'week' ? (
        <ol className="grid grid-cols-1 gap-2 lg:grid-cols-7">
          {days.map((d) => (
            <li key={d} className={`min-w-0 rounded border bg-[var(--color-panel)] p-2 lg:min-h-48 ${d === today ? 'border-[var(--color-accent)]' : 'border-[var(--color-line)]'}`}>
              <h3 className="text-xs font-medium" aria-current={d === today ? 'date' : undefined}>{fmtDay(d)}{d === today ? ' · today' : ''}</h3>
              {byDay.has(d)
                ? <ul className="mt-1.5 flex flex-col gap-2">{byDay.get(d)!.map((e) => <Entry key={e.key} e={e} dense />)}</ul>
                : <p className="mt-1.5 text-xs text-[var(--color-muted)]">Nothing dated.</p>}
            </li>
          ))}
        </ol>
      ) : null}

      {view === 'agenda' ? <Agenda /> : null}
    </>
  )
}
