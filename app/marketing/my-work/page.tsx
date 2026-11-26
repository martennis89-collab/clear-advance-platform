import Link from 'next/link'
import type { ReactNode } from 'react'
import { BUTTON_PRIMARY, BUTTON_SMALL, Empty, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TH, Tag, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { hrefFor } from '@/lib/marketing/links'
import { loadMatrix } from '@/lib/marketing/matrix'
import { DEFINITIONS } from '@/lib/marketing/metrics'
import { getSettings, list } from '@/lib/marketing/service'
import { FORMATS, type Asset, type Brief, type Campaign, type Client, type Experiment, type Knowledge, type Opportunity, type Task } from '@/lib/marketing/types'
import { DAY_NAMES, OPEN_STATUSES, addDays, byUrgency, fmtDay, fmtLongDay, isoWeek, rhythmDayIndex, sofiaToday, title as words, weekStart, weekdayIndex } from '../tasks/shared'
import { ClientHealth, WorkPipeline } from '@/components/marketing/ops-overview'
import { createRhythmTasks } from './actions'

export const dynamic = 'force-dynamic'

/**
 * The marketing director's own page: what to do today, what to make, what to
 * look at, and why each of those matters. No settings, no connectors, no
 * engineering. Everything is a link to the place the work is done.
 */

const Why = ({ children }: { children: ReactNode }) => <p className="mt-3 border-t border-[var(--color-line)] pt-2 text-xs leading-5 text-[var(--color-muted)]"><span className="font-medium">Why this matters: </span>{children}</p>

const GLOSSARY: [string, string][] = [
  ['Angle', 'The strategic reason a patient may engage: the motivation an advertisement speaks to. One treatment has several angles.'],
  ['Concept', 'One specific creative idea that expresses an angle. Several concepts can serve the same angle.'],
  ['Hook', 'The opening message of a concept: the first line or first second, the part that earns attention.'],
  ['Execution (brief)', 'One concept, hook, format and offer written up for one client. The brief is what gets produced.'],
  ['Asset', 'A file: an image or a video. It lives in the Creative Library and belongs to a brief.'],
  ['Ad', 'The published advertising entity on the platform that carries an asset. One asset can be in several ads.'],
  ['Experiment', 'A structured evaluation of one or more of the above, with a hypothesis and a decision rule written before it starts.'],
  ['Operational status', 'What is being done with a concept for a client: planned, brief created, in production, awaiting review, published, in active delivery. "Published" is not "delivering": delivery has to be observed.'],
  ['Evidence status', 'What testing has shown: untested, insufficient data, inconclusive, promising, validated, unsuccessful, needs retesting. Only an evaluated experiment changes it.'],
  ['Applicability status', 'Whether a concept suits a client at all: applicable, requires review (a fact it depends on is not verified) or not applicable. It says nothing about whether it works.'],
  ['Observational', 'Comparing what the platform chose to deliver. Useful, but the platform decided who saw what, so differences can come from the audience and not the creative. Never called an A/B test.'],
  ['Controlled', 'A test where the split is set up deliberately (the platform\'s own A/B tool, or separate comparable ad sets), so the variants reached comparable people.'],
]

export default async function MyWork({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  const today = sofiaToday()
  const monday = weekStart(today)
  const sunday = addDays(monday, 6)

  const [clients, myTasks, briefs, reviewAssets, campaigns, experiments, unreviewed, opportunities, sops, settings, matrix] = await Promise.all([
    list<Client>(db.from('mkt_clients').select('*').neq('status', 'archived').order('name'), 'clients'),
    list<Task>(db.from('mkt_tasks').select('*').eq('assignee_id', session.id).in('status', OPEN_STATUSES), 'tasks'),
    list<Pick<Brief, 'id' | 'code' | 'title' | 'format' | 'client_id' | 'created_by' | 'updated_at'>>(db.from('mkt_briefs').select('id, code, title, format, client_id, created_by, updated_at').eq('status', 'approved').order('updated_at'), 'briefs'),
    list<Pick<Asset, 'id' | 'title' | 'client_id' | 'updated_at'>>(db.from('mkt_assets').select('id, title, client_id, updated_at').eq('status', 'in_review').order('updated_at'), 'assets'),
    list<Pick<Campaign, 'id' | 'name' | 'status' | 'launch_date' | 'review_date' | 'client_id'>>(db.from('mkt_campaigns').select('id, name, status, launch_date, review_date, client_id').in('status', ['draft', 'awaiting_approval', 'approved', 'ready', 'published']), 'campaigns'),
    list<Pick<Experiment, 'id' | 'status' | 'review_date' | 'client_id'>>(db.from('mkt_experiments').select('id, status, review_date, client_id').in('status', ['running', 'in_review']), 'experiments'),
    list<{ id: string }>(db.from('mkt_research').select('id').eq('status', 'unreviewed').limit(1000), 'research'),
    list<Opportunity>(db.from('mkt_opportunities').select('*').eq('status', 'open').order('score', { ascending: false }).limit(3), 'opportunities'),
    list<Pick<Knowledge, 'id' | 'code' | 'title' | 'body' | 'status'>>(db.from('mkt_knowledge').select('id, code, title, body, status').eq('category', 'sop').neq('status', 'archived').order('code'), 'procedures'),
    getSettings(db),
    loadMatrix(db),
  ])
  const made = briefs.length
    ? new Set((await list<{ brief_id: string | null }>(db.from('mkt_assets').select('brief_id').in('brief_id', briefs.map((b) => b.id)).neq('status', 'archived'), 'brief assets')).map((a) => a.brief_id))
    : new Set<string | null>()
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const clientName = (id: string | null) => (id ? clientOf.get(id)?.name ?? null : null)

  // ------------------------------------------------------------------ tasks
  const dueNow = myTasks.filter((t) => t.due_date && t.due_date <= today).sort((a, b) => a.due_date!.localeCompare(b.due_date!) || byUrgency(a, b))
  const pressing = myTasks.filter((t) => !dueNow.includes(t) && (t.priority === 'urgent' || t.priority === 'high')).sort(byUrgency)
  const week = DAY_NAMES.map((name, i) => ({ name, day: addDays(monday, i), tasks: myTasks.filter((t) => t.due_date === addDays(monday, i)).sort(byUrgency) }))
  const research = myTasks.filter((t) => t.category === 'research').sort(byUrgency)

  const taskLine = (t: Task) => (
    <li key={t.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-1.5">
      <Link href={hrefFor('task', t.id)} className={`${LINK} min-w-0 break-words`}>{t.title}</Link>
      {t.priority === 'urgent' || t.priority === 'high' ? <Tag tone={t.priority === 'urgent' ? 'stop' : 'wait'}>{words(t.priority)}</Tag> : null}
      <span className="text-xs text-[var(--color-muted)]">
        {[clientName(t.client_id), t.due_date ? (t.due_date < today ? `overdue since ${fmtDay(t.due_date)}` : t.due_date === today ? 'due today' : `due ${fmtDay(t.due_date)}`) : 'no date'].filter(Boolean).join(' · ')}
      </span>
    </li>
  )

  // -------------------------------------------------------------- production
  const waiting = briefs.filter((b) => !made.has(b.id))
  const toProduce = waiting.filter((b) => b.created_by === session.id || b.created_by === null)
  const colleagues = waiting.length - toProduce.length
  const upcoming = campaigns.filter((c) => c.status !== 'published' || (c.launch_date && c.launch_date >= today)).sort((a, b) => (a.launch_date ?? '9999').localeCompare(b.launch_date ?? '9999')).slice(0, 8)

  // ------------------------------------------------- per client, from records
  // A concept can sit under several angles and treatments; for one client it is one concept, counted once.
  const coverage = clients.map((client) => {
    const cells = new Map<string, { evidence: string; operational: string }>()
    for (const t of matrix.treatments) for (const a of t.angles) for (const c of a.concepts) {
      const cell = c.cells[client.id]
      if (cell && cell.applicability !== 'not_applicable') cells.set(c.concept.id, cell)
    }
    const all = [...cells.values()]
    const reviews = [
      ...campaigns.filter((c) => c.client_id === client.id && c.status === 'published' && c.review_date).map((c) => c.review_date!),
      ...experiments.filter((e) => e.client_id === client.id && e.review_date).map((e) => e.review_date!),
    ].sort()
    return {
      client,
      applicable: all.length,
      untested: all.filter((c) => c.evidence === 'untested').length,
      testing: all.filter((c) => c.evidence === 'insufficient_data').length,
      evidence: all.filter((c) => c.evidence !== 'untested' && c.evidence !== 'insufficient_data').length,
      delivering: all.filter((c) => c.operational === 'active_delivery').length,
      running: experiments.filter((e) => e.client_id === client.id && e.status === 'running').length,
      nextReview: reviews[0] ?? null,
    }
  })

  const rhythm = (settings?.weekly_rhythm ?? []).map((entry) => ({ ...entry, index: rhythmDayIndex(entry.day) }))
  const todayIndex = weekdayIndex(today)

  return (
    <>
      <PageHeader
        title="My work"
        lead={`${fmtLongDay(today)}. Your priorities, what to produce and review, and where each client stands.`}
        crumbs={[['Command Centre', '/marketing']]}
        actions={<><Link href="/marketing/review" className={BUTTON_SMALL}>Review queue</Link><Link href="/marketing/reconcile" className={BUTTON_SMALL}>Reconciliation</Link>{can('write') ? <Link href="/marketing/tasks?new=1" className={BUTTON_PRIMARY}>New task</Link> : null}</>}
      />
      <Notice error={q.error} ok={q.ok} />

      <Panel title="Today's priorities" note="Your open tasks that are due or overdue, then the high-priority ones." actions={<Link href="/marketing/tasks?assignee=me" className={BUTTON_SMALL}>All my tasks</Link>}>
        {dueNow.length || pressing.length ? (
          <ul className="divide-y divide-[var(--color-line)] text-sm">{[...dueNow, ...pressing].map(taskLine)}</ul>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">Nothing is due today and nothing is marked high priority. The sections below show what could be moved forward.</p>
        )}
      </Panel>

      <WorkPipeline db={db} matrix={matrix} />
      <ClientHealth db={db} clients={clients} />

      <Panel title="This week" note={`${fmtDay(monday)} – ${fmtDay(sunday)} · ${isoWeek(today)}`} actions={<Link href="/marketing/calendar?view=week&owner=me" className={BUTTON_SMALL}>Week in the calendar</Link>}>
        <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-7">
          {week.map(({ name, day, tasks }) => (
            <li key={day} className={`min-w-0 rounded border px-2.5 py-2 ${day === today ? 'border-[var(--color-accent)]' : 'border-[var(--color-line)]'}`}>
              <h3 className="text-xs font-medium" aria-current={day === today ? 'date' : undefined}>{name.slice(0, 3)} {Number(day.slice(8))}{day === today ? ' · today' : ''}</h3>
              {tasks.length ? (
                <ul className="mt-1 flex flex-col gap-1 text-sm">
                  {tasks.map((t) => <li key={t.id}><Link href={hrefFor('task', t.id)} className={`${LINK} break-words`}>{t.title}</Link></li>)}
                </ul>
              ) : <p className="mt-1 text-xs text-[var(--color-muted)]">—</p>}
            </li>
          ))}
        </ol>
      </Panel>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Panel title="Creatives to produce" note="Approved briefs of yours, or with no author, that have no asset yet." actions={<Link href="/marketing/studio" className={BUTTON_SMALL}>Creative studio</Link>}>
          {toProduce.length ? (
            <ul className="divide-y divide-[var(--color-line)] text-sm">
              {toProduce.map((b) => (
                <li key={b.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
                  <Link href={hrefFor('brief', b.id)} className={`${LINK} min-w-0 break-words`}>{b.code} {b.title}</Link>
                  <span className="text-xs text-[var(--color-muted)]">{[clientName(b.client_id), FORMATS[b.format]?.label ?? b.format].filter(Boolean).join(' · ')}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-[var(--color-muted)]">No approved brief of yours is waiting for a creative. A brief appears here once it is approved in the Creative studio.</p>}
          {colleagues > 0 ? <p className="mt-2 text-xs text-[var(--color-muted)]">{colleagues} more approved brief{colleagues === 1 ? '' : 's'} written by colleagues {colleagues === 1 ? 'has' : 'have'} no asset yet. <Link href="/marketing/studio?status=approved" className={LINK}>See them in the studio</Link></p> : null}
          <Why>An approved brief with nothing made from it is a decision nobody has acted on. Until the asset exists the concept cannot be published, so it cannot be tested.</Why>
        </Panel>

        <Panel title="Creatives to review" note="Assets someone has sent for review, oldest first." actions={<Link href="/marketing/tasks?view=approvals" className={BUTTON_SMALL}>All approvals</Link>}>
          {reviewAssets.length ? (
            <ul className="divide-y divide-[var(--color-line)] text-sm">
              {reviewAssets.slice(0, 10).map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
                  <Link href={hrefFor('asset', a.id)} className={`${LINK} min-w-0 break-words`}>{a.title}</Link>
                  <span className="text-xs text-[var(--color-muted)]">{[clientName(a.client_id), `waiting since ${fmtDate(a.updated_at)}`].filter(Boolean).join(' · ')}</span>
                </li>
              ))}
              {reviewAssets.length > 10 ? <li className="py-1.5 text-xs text-[var(--color-muted)]">and {reviewAssets.length - 10} more in the approvals queue</li> : null}
            </ul>
          ) : <p className="text-sm text-[var(--color-muted)]">No creative is waiting for review.</p>}
          <Why>Review is where claims, patient consent and usage rights are checked. A creative that waits here is the cheapest delay to remove.</Why>
        </Panel>
      </div>

      <Panel title="Upcoming campaigns" note="Drafts, those awaiting approval, approved or ready, and published ones with a launch date still ahead." actions={<Link href="/marketing/campaigns" className={BUTTON_SMALL}>Campaigns</Link>}>
        {upcoming.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Campaign</th><th className={TH}>Client</th><th className={TH}>Status</th><th className={TH}>Launch</th><th className={TH}>Review</th></tr></thead>
              <tbody>
                {upcoming.map((c) => (
                  <tr key={c.id}>
                    <td className={`${TD} min-w-48`}><Link href={hrefFor('campaign', c.id)} className={LINK}>{c.name}</Link></td>
                    <td className={TD}>{clientName(c.client_id) ?? '—'}</td>
                    <td className={TD}><StatusTag status={c.status} /></td>
                    <td className={`${TD} whitespace-nowrap`}>{c.launch_date ? fmtDay(c.launch_date) : <span className="text-[var(--color-muted)]">not dated</span>}</td>
                    <td className={`${TD} whitespace-nowrap`}>{c.review_date ? fmtDay(c.review_date) : <span className="text-[var(--color-muted)]">not dated</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty action={<Link href="/marketing/campaigns" className={BUTTON_SMALL}>Plan a campaign</Link>}>No campaign is being planned. A campaign plan brings together the creatives, budget, landing page and tracking for one launch.</Empty>}
      </Panel>

      <Panel title="Client status" note="One line per client, read from its records.">
        {coverage.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Client</th><th className={TH}>Stage</th><th className={`${TH} text-right`}>Concepts delivering</th><th className={`${TH} text-right`}>Experiments running</th><th className={TH}>Next review</th></tr></thead>
              <tbody>
                {coverage.map(({ client, delivering, running, nextReview }) => (
                  <tr key={client.id}>
                    <td className={TD}><Link href={hrefFor('client', client.id, client.code)} className={LINK}>{client.name}</Link></td>
                    <td className={TD}><StatusTag status={client.status} /></td>
                    <td className={`${TD} text-right tabular-nums`}>{delivering}</td>
                    <td className={`${TD} text-right tabular-nums`}>{running}</td>
                    <td className={`${TD} whitespace-nowrap`}>{nextReview ? <span className={nextReview < today ? 'text-red-800' : undefined}>{fmtDay(nextReview)}{nextReview < today ? ' · overdue' : ''}</span> : <span className="text-[var(--color-muted)]">none dated</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty action={<Link href="/marketing/clients" className={BUTTON_SMALL}>Set up a client</Link>}>No clients yet.</Empty>}
        <p className="mt-2 text-xs text-[var(--color-muted)]">"Delivering" counts concepts with an ad whose delivery was observed in imported or synced data, not ads that are merely published.</p>
      </Panel>

      <Panel
        id="rhythm" title="Weekly production plan" note="The agency's weekly operating rhythm, from Settings."
        actions={can('write') && rhythm.length ? <form action={createRhythmTasks}><button type="submit" className={BUTTON_SMALL}>Create this week&apos;s rhythm tasks</button></form> : null}
      >
        {rhythm.length ? (
          <ol className="flex flex-col gap-2">
            {rhythm.map((entry, i) => (
              <li key={i} aria-current={entry.index === todayIndex ? 'date' : undefined}
                className={`rounded border px-3 py-2 text-sm ${entry.index === todayIndex ? 'border-[var(--color-accent)]' : 'border-[var(--color-line)]'}`}>
                <p className="font-medium">
                  <span className="mr-2 text-xs font-normal text-[var(--color-muted)]">{entry.index === null ? entry.day : DAY_NAMES[entry.index]}{entry.index === todayIndex ? ' · today' : ''}</span>
                  {entry.title}
                </p>
                {entry.body ? <p className="mt-0.5 whitespace-pre-wrap text-[var(--color-muted)]">{entry.body}</p> : null}
              </li>
            ))}
          </ol>
        ) : <Empty action={<Link href="/marketing/settings" className={BUTTON_SMALL}>Open Settings</Link>}>No weekly rhythm is set. It is loaded with the master library, or written in Settings.</Empty>}
        <Why>The rhythm keeps research, production, launches and review from crowding each other out. The button creates this week&apos;s tasks for you once; pressing it again creates nothing new.</Why>
      </Panel>

      <Panel title="Testing coverage" note="Per client: of the concepts that apply to it, how many have never been tested, are being tested, or have an evaluated result." actions={<Link href="/marketing/matrix" className={BUTTON_SMALL}>Coverage matrix</Link>}>
        {coverage.some((c) => c.applicable) ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Client</th><th className={`${TH} text-right`}>Applicable concepts</th><th className={`${TH} text-right`}>Untested</th><th className={`${TH} text-right`}>Being tested</th><th className={`${TH} text-right`}>With evidence</th></tr></thead>
              <tbody>
                {coverage.filter((c) => c.applicable).map(({ client, applicable, untested, testing, evidence }) => (
                  <tr key={client.id}>
                    <td className={TD}><Link href={`/marketing/matrix?client=${client.code}`} className={LINK}>{client.name}</Link></td>
                    <td className={`${TD} text-right tabular-nums`}>{applicable}</td>
                    <td className={`${TD} text-right tabular-nums`}>{untested}</td>
                    <td className={`${TD} text-right tabular-nums`}>{testing}</td>
                    <td className={`${TD} text-right tabular-nums`}>{evidence}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty action={<Link href="/marketing/clients" className={BUTTON_SMALL}>Assign treatments to a client</Link>}>No client has a treatment assigned yet, so there are no concepts to cover.</Empty>}
        <Why>"With evidence" includes inconclusive and unsuccessful results: knowing a concept did not work is evidence too. "Being tested" means an experiment is running and has shown nothing yet.</Why>
      </Panel>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Panel title="Research assignments" actions={<Link href="/marketing/research?status=unreviewed" className={BUTTON_SMALL}>Unreviewed research</Link>}>
          {research.length ? <ul className="divide-y divide-[var(--color-line)] text-sm">{research.map(taskLine)}</ul> : <p className="text-sm text-[var(--color-muted)]">No research task is assigned to you.</p>}
          <p className="mt-2 text-sm">
            {unreviewed.length ? <><Link href="/marketing/research?status=unreviewed" className={LINK}>{unreviewed.length} research record{unreviewed.length === 1 ? '' : 's'}</Link> not reviewed yet.</> : <span className="text-[var(--color-muted)]">Every saved research record has been reviewed.</span>}
          </p>
          <Why>A saved competitor advertisement is only useful once someone has written down the idea behind it. Reviewing is what turns a screenshot into a concept worth testing.</Why>
        </Panel>

        <Panel title="Guidance" note="The three highest-ranked open opportunities, with the reasoning behind each." actions={<Link href="/marketing#opportunities" className={BUTTON_SMALL}>All opportunities</Link>}>
          {opportunities.length ? (
            <ul className="flex flex-col gap-3 text-sm">
              {opportunities.map((o) => (
                <li key={o.id}>
                  {o.href?.startsWith('/marketing') ? <Link href={o.href} className={`${LINK} font-medium`}>{o.title}</Link> : <span className="font-medium">{o.title}</span>}
                  <p className="mt-0.5 text-[var(--color-muted)]">{o.reasoning}</p>
                  <p className="mt-1"><Tag tone={o.origin === 'ai' ? 'wait' : 'quiet'}>{o.origin === 'ai' ? 'AI suggestion — review before acting' : 'Suggested by rules over current records'}</Tag></p>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-[var(--color-muted)]">No open opportunities. They are refreshed on the <Link href="/marketing#opportunities" className={LINK}>Command Centre</Link>.</p>}
          <Why>These are suggestions computed from the records, not instructions and not forecasts. Decide on each one on the Command Centre: convert it to a task, defer it or dismiss it.</Why>
        </Panel>
      </div>

      <Panel title="Operating procedures" note="How the agency does recurring work. Kept in Marketing intelligence under the category SOP." actions={<Link href="/marketing/intelligence?category=sop" className={BUTTON_SMALL}>Edit in Marketing intelligence</Link>}>
        {sops.length ? (
          <div className="flex flex-col gap-2">
            {sops.map((s) => (
              <details key={s.id} className="rounded border border-[var(--color-line)]">
                <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="font-medium">{s.title}</span>
                  {s.status !== 'approved' ? <StatusTag status={s.status} /> : null}
                </summary>
                <div className="border-t border-[var(--color-line)] px-3 py-2 text-sm">
                  <p className="whitespace-pre-wrap break-words">{s.body || 'This procedure has no text yet.'}</p>
                  <p className="mt-2 text-xs"><Link href={hrefFor('knowledge', s.id)} className={LINK}>Open {s.code}</Link></p>
                </div>
              </details>
            ))}
          </div>
        ) : <Empty action={<Link href="/marketing/intelligence" className={BUTTON_SMALL}>Marketing intelligence</Link>}>No operating procedures are written yet. A procedure is a knowledge item with the category SOP.</Empty>}

        <details className="mt-3 rounded border border-[var(--color-line)]">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Glossary: the words this workspace uses</summary>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 border-t border-[var(--color-line)] px-3 py-3 text-sm sm:grid-cols-2">
            {GLOSSARY.map(([term, meaning]) => (
              <div key={term}><dt className="font-medium">{term}</dt><dd className="text-[var(--color-muted)]">{meaning}</dd></div>
            ))}
            {Object.entries(DEFINITIONS).map(([key, d]) => (
              <div key={key}><dt className="font-medium">{d.label}</dt><dd className="text-[var(--color-muted)]">{d.of.charAt(0).toUpperCase() + d.of.slice(1)}.</dd></div>
            ))}
          </dl>
        </details>
      </Panel>
    </>
  )
}
