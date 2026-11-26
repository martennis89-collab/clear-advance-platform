import Link from 'next/link'
import type { ReactNode } from 'react'
import {
  BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, Empty, Figure, INPUT, LINK, Notice, PageHeader, Panel, SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TH, Tag,
  fmtDate, fmtWhen,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { hrefFor } from '@/lib/marketing/links'
import { div, fmtCount, fmtMoney } from '@/lib/marketing/metrics'
import { list } from '@/lib/marketing/service'
import type { Activity, Asset, Brief, Campaign, Client, DataSource, Experiment, Learning, Opportunity, Performance, Task } from '@/lib/marketing/types'
import { ClientHealth, WorkPipeline } from '@/components/marketing/ops-overview'
import { approveOpportunity, convertOpportunityToTask, deferOpportunity, dismissOpportunity, refreshOpportunityList } from './actions'
import { OPEN_STATUSES, addDays, byUrgency, fmtDay, fmtLongDay, linkedHref, loadStaff, sofiaToday, title as words } from './tasks/shared'

export const dynamic = 'force-dynamic'

/**
 * The Command Centre: what needs a person today, then what is worth knowing.
 *
 * Everything on it is a link to the record it is about. A figure with no data
 * behind it is said to have no data; it is never shown as zero.
 */

interface SyncRun { id: string; provider: string; mode: 'live' | 'fixture'; status: 'running' | 'ok' | 'failed'; error: string | null; started_at: string; finished_at: string | null }
type Perf = Pick<Performance, 'client_id' | 'campaign_id' | 'ad_id' | 'day' | 'spend' | 'impressions' | 'clicks' | 'source'>
type View = 'founder' | 'director'

const ACTORS: Record<Activity['actor_kind'], string> = { user: 'Someone', automation: 'An automation', sync: 'A sync', ai: 'The AI strategist' }

/** "brief.approved" -> "brief approved". The audit trail holds codes; this only spaces them. */
const describe = (action: string): string => action.replaceAll('.', ' ').replaceAll('_', ' ')

export default async function CommandCentre({ searchParams }: { searchParams: Promise<{ view?: string; error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can, session, role } = await requireMarketing()
  const today = sofiaToday()
  const view: View = q.view === 'founder' || q.view === 'director' ? q.view : role === 'owner' ? 'founder' : 'director'

  const [treatments, playbooks] = await Promise.all([
    list<{ id: string }>(db.from('mkt_treatments').select('id').limit(1), 'treatments'),
    list<{ id: string }>(db.from('mkt_playbooks').select('id').limit(1), 'playbooks'),
  ])
  const switcher = (
    <nav aria-label="View" className="flex gap-1 text-xs">
      {(['founder', 'director'] as const).map((v) => (
        <Link key={v} href={`/marketing?view=${v}`} aria-current={v === view ? 'page' : undefined}
          className={`rounded border px-2 py-1 ${v === view ? 'border-[var(--color-accent)] font-medium text-[var(--color-ink)]' : 'border-[var(--color-line)] text-[var(--color-muted)] hover:text-[var(--color-ink)]'}`}>
          {v === 'founder' ? 'Founder view' : 'Director view'}
        </Link>
      ))}
    </nav>
  )
  const header = (
    <PageHeader
      title="Command Centre" lead={`${fmtLongDay(today)} · Sofia`}
      actions={<><Link href="/marketing/reconcile" className={BUTTON_SMALL}>Reconciliation</Link><Link href="/marketing/review" className={BUTTON_SMALL}>Review queue</Link>{switcher}</>}
    />
  )

  if (!treatments.length && !playbooks.length) {
    return (
      <>
        {header}
        <Notice error={q.error} ok={q.ok} />
        <Panel title="Set up the Marketing OS" note="Nothing is loaded yet. Three steps, in this order, and this page starts working.">
          <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm">
            <li>
              <Link href="/marketing/playbooks" className={LINK}>Load the master library</Link>
              <p className="text-xs text-[var(--color-muted)]">Treatments, playbooks, angles, concepts and hooks. It arrives as starter content marked for review, not as validated intelligence.</p>
            </li>
            <li>
              <Link href="/marketing/clients" className={LINK}>Set up clients</Link>
              <p className="text-xs text-[var(--color-muted)]">Each client inherits the playbooks of the treatments it is assigned; only what differs for that client is stored with it.</p>
            </li>
            <li>
              <Link href="/marketing/campaigns/import" className={LINK}>Import existing campaigns</Link> and <Link href="/marketing/library" className={LINK}>record existing creatives</Link>
              <p className="text-xs text-[var(--color-muted)]">Reconciliation: what is already running is matched to concepts, so the coverage matrix starts from what exists rather than from empty.</p>
            </li>
          </ol>
        </Panel>
      </>
    )
  }

  const from30 = addDays(today, -29)
  const [clients, tasks, assets, briefs, experiments, campaigns, runs, perf, open, approved, refreshed, learnings, activity, staff] = await Promise.all([
    list<Client>(db.from('mkt_clients').select('*').neq('status', 'archived').order('name'), 'clients'),
    list<Task>(db.from('mkt_tasks').select('*').in('status', OPEN_STATUSES), 'tasks'),
    list<Pick<Asset, 'id' | 'title' | 'status' | 'client_id' | 'updated_at'>>(db.from('mkt_assets').select('id, title, status, client_id, updated_at').in('status', ['draft', 'revision_requested', 'in_review']).order('updated_at'), 'assets'),
    list<Pick<Brief, 'id' | 'title' | 'code' | 'client_id'>>(db.from('mkt_briefs').select('id, title, code, client_id').eq('status', 'in_review'), 'briefs'),
    list<Pick<Experiment, 'id' | 'title' | 'status' | 'review_date' | 'client_id'>>(db.from('mkt_experiments').select('id, title, status, review_date, client_id').in('status', ['running', 'in_review']), 'experiments'),
    list<Pick<Campaign, 'id' | 'name' | 'status' | 'origin' | 'adopted_at' | 'review_date' | 'launch_date' | 'client_id'>>(db.from('mkt_campaigns').select('id, name, status, origin, adopted_at, review_date, launch_date, client_id').in('status', ['draft', 'awaiting_approval', 'approved', 'ready', 'published']), 'campaigns'),
    list<SyncRun>(db.from('mkt_sync_runs').select('id, provider, mode, status, error, started_at, finished_at').order('started_at', { ascending: false }).limit(200), 'sync runs'),
    list<Perf>(db.from('mkt_performance').select('client_id, campaign_id, ad_id, day, spend, impressions, clicks, source').gte('day', from30).lte('day', today).limit(20000), 'performance'),
    list<Opportunity>(db.from('mkt_opportunities').select('*').eq('status', 'open').order('score', { ascending: false }).limit(8), 'opportunities'),
    list<Opportunity>(db.from('mkt_opportunities').select('*').eq('status', 'approved').is('task_id', null).order('score', { ascending: false }).limit(5), 'approved opportunities'),
    list<Pick<Activity, 'created_at'>>(db.from('mkt_activity').select('created_at').eq('action', 'opportunities.refreshed').order('created_at', { ascending: false }).limit(1), 'refresh'),
    list<Learning>(db.from('mkt_learnings').select('*').order('created_at', { ascending: false }).limit(5), 'learnings'),
    list<Activity>(db.from('mkt_activity').select('*').order('created_at', { ascending: false }).limit(12), 'activity'),
    loadStaff(db, session),
  ])
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const clientName = (id: string | null) => (id ? clientOf.get(id)?.name ?? null : null)
  const personOf = new Map(staff.map((p) => [p.id, p.label]))

  // ------------------------------------------------------- needs attention
  const overdue = tasks.filter((t) => t.due_date && t.due_date < today).sort(byUrgency)
  const inReview = assets.filter((a) => a.status === 'in_review')
  const inProduction = assets.filter((a) => a.status !== 'in_review')
  const lateExperiments = experiments.filter((e) => e.review_date && e.review_date < today)
  const lateCampaigns = campaigns.filter((c) => c.status === 'published' && c.review_date && c.review_date < today)
  const latestRun = new Map<string, SyncRun>()
  for (const r of runs) if (!latestRun.has(r.provider)) latestRun.set(r.provider, r)
  // A failed fixture run is a QA exercise, not a broken connector: it stays in Integration health, tagged, and is not raised as an alarm.
  const latestLive = new Map<string, SyncRun>()
  for (const r of runs) if (r.mode !== 'fixture' && !latestLive.has(r.provider)) latestLive.set(r.provider, r)
  const failedRuns = [...latestLive.values()].filter((r) => r.status === 'failed')
  const onboarding = clients.filter((c) => c.status === 'onboarding')

  const item = (key: string, href: string, label: ReactNode, tag: string, tone: 'wait' | 'stop' = 'wait') => (
    <li key={key} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-1.5">
      <Tag tone={tone}>{tag}</Tag>
      <Link href={href} className={`${LINK} min-w-0 break-words`}>{label}</Link>
    </li>
  )
  const attention: ReactNode[] = [
    ...overdue.slice(0, 6).map((t) => item(`t${t.id}`, hrefFor('task', t.id), <>{t.title} <span className="text-[var(--color-muted)]">· due {fmtDay(t.due_date!)}{clientName(t.client_id) ? ` · ${clientName(t.client_id)}` : ''}</span></>, 'Overdue task', 'stop')),
    ...(overdue.length > 6 ? [item('tmore', '/marketing/tasks?due=overdue', `${overdue.length - 6} more overdue tasks`, 'Overdue task', 'stop')] : []),
    ...inReview.slice(0, 5).map((a) => item(`a${a.id}`, hrefFor('asset', a.id), <>{a.title} <span className="text-[var(--color-muted)]">{clientName(a.client_id) ? `· ${clientName(a.client_id)}` : ''}</span></>, 'Creative to review')),
    ...(inReview.length > 5 ? [item('amore', '/marketing/tasks?view=approvals', `${inReview.length - 5} more creatives to review`, 'Creative to review')] : []),
    ...briefs.slice(0, 5).map((b) => item(`b${b.id}`, hrefFor('brief', b.id), <>{b.code} {b.title}</>, 'Brief to review')),
    ...(briefs.length > 5 ? [item('bmore', '/marketing/tasks?view=approvals', `${briefs.length - 5} more briefs to review`, 'Brief to review')] : []),
    ...lateExperiments.map((e) => item(`e${e.id}`, hrefFor('experiment', e.id), <>{e.title} <span className="text-[var(--color-muted)]">· review was due {fmtDay(e.review_date!)}</span></>, 'Experiment past review')),
    ...lateCampaigns.map((c) => item(`c${c.id}`, hrefFor('campaign', c.id), <>{c.name} <span className="text-[var(--color-muted)]">· review was due {fmtDay(c.review_date!)}</span></>, 'Campaign past review')),
    ...failedRuns.map((r) => item(`r${r.id}`, '/marketing/integrations', <>{words(r.provider)} <span className="text-[var(--color-muted)]">· last run failed {fmtWhen(r.finished_at ?? r.started_at)}</span></>, 'Connector failed', 'stop')),
    ...onboarding.map((c) => item(`o${c.id}`, hrefFor('client', c.id, c.code), <>{c.name} <span className="text-[var(--color-muted)]">· onboarding not finished</span></>, 'Onboarding')),
  ]

  // ---------------------------------------------------------------- delivery
  // A campaign can have a campaign-level row and ad-level rows for the same day. Counting both would double the spend, so the ad rows win.
  const adDays = new Set(perf.filter((r) => r.ad_id && r.campaign_id).map((r) => `${r.campaign_id}:${r.day}`))
  const rows = perf.filter((r) => r.ad_id || !adDays.has(`${r.campaign_id}:${r.day}`))
  const sum = (rs: Perf[], key: 'spend' | 'impressions' | 'clicks') => rs.reduce((n, r) => n + Number(r[key]), 0)
  const from7 = addDays(today, -6)
  const from14 = addDays(today, -13)
  const delivery = clients
    .map((client) => {
      const mine = rows.filter((r) => r.client_id === client.id)
      const current = mine.filter((r) => r.day >= from7)
      const previous = mine.filter((r) => r.day >= from14 && r.day < from7)
      return { client, mine, current, previous, sources: [...new Set(mine.map((r) => r.source))] as DataSource[], days: new Set(mine.map((r) => r.day)).size }
    })
    .filter((d) => d.mine.length)
  const comparable = delivery.filter((d) => d.current.length && d.previous.length)
  const change = (current: number, previous: number): string => {
    const share = div(current - previous, previous)
    if (share === null) return 'no comparison (previous 7 days were 0)'
    if (Math.abs(share) < 0.005) return 'unchanged'
    return `${share > 0 ? 'up' : 'down'} ${Math.abs(share * 100).toFixed(Math.abs(share) < 0.1 ? 1 : 0)}%`
  }

  const soon = addDays(today, 14)
  const launches = campaigns.filter((c) => c.launch_date && c.launch_date >= today && c.launch_date <= soon).sort((a, b) => a.launch_date!.localeCompare(b.launch_date!))
  const mineToday = tasks.filter((t) => t.assignee_id === session.id && t.due_date && t.due_date <= today).sort(byUrgency)

  // ---------------------------------------------------------------- sections
  const sections: Record<string, ReactNode> = {
    // What needs producing, approving, testing, evidence and review, then the clients whose records cannot yet be relied on.
    pipeline: <WorkPipeline key="pipeline" db={db} />,
    clientHealth: <ClientHealth key="clientHealth" db={db} clients={clients} />,

    attention: (
      <Panel key="attention" title="Needs attention now" note={attention.length ? 'Each line opens the record it is about.' : undefined}>
        {attention.length ? <ul className="divide-y divide-[var(--color-line)] text-sm">{attention}</ul> : <p className="text-sm text-[var(--color-muted)]">Nothing is waiting on you.</p>}
      </Panel>
    ),

    today: (
      <Panel key="today" title="Today" note="Your tasks, the production queue and what launches next." actions={<Link href="/marketing/my-work" className={BUTTON_SMALL}>My work</Link>}>
        <div className="grid grid-cols-1 gap-4 text-sm md:grid-cols-3">
          <div>
            <h3 className="text-xs font-medium text-[var(--color-muted)]">My tasks due today or overdue</h3>
            {mineToday.length ? (
              <ul className="mt-1 flex flex-col gap-1">
                {mineToday.slice(0, 6).map((t) => (
                  <li key={t.id}><Link href={hrefFor('task', t.id)} className={LINK}>{t.title}</Link>{t.due_date! < today ? <span className="text-red-800"> · overdue</span> : null}</li>
                ))}
                {mineToday.length > 6 ? <li><Link href="/marketing/tasks?assignee=me&due=today" className={LINK}>{mineToday.length - 6} more</Link></li> : null}
              </ul>
            ) : <p className="mt-1 text-[var(--color-muted)]">Nothing due today.</p>}
          </div>
          <div>
            <h3 className="text-xs font-medium text-[var(--color-muted)]">Production queue</h3>
            {inProduction.length ? (
              <ul className="mt-1 flex flex-col gap-1">
                {inProduction.slice(0, 6).map((a) => (
                  <li key={a.id}><Link href={hrefFor('asset', a.id)} className={LINK}>{a.title}</Link>{a.status === 'revision_requested' ? <span className="text-amber-800"> · revision requested</span> : null}</li>
                ))}
                {inProduction.length > 6 ? <li className="text-[var(--color-muted)]">and {inProduction.length - 6} more in the <Link href="/marketing/library" className={LINK}>library</Link></li> : null}
              </ul>
            ) : <p className="mt-1 text-[var(--color-muted)]">No creative is being produced.</p>}
          </div>
          <div>
            <h3 className="text-xs font-medium text-[var(--color-muted)]">Launches in the next 14 days</h3>
            {launches.length ? (
              <ul className="mt-1 flex flex-col gap-1">
                {launches.slice(0, 6).map((c) => (
                  <li key={c.id}><Link href={hrefFor('campaign', c.id)} className={LINK}>{c.name}</Link> <span className="text-[var(--color-muted)]">· {fmtDay(c.launch_date!)}{c.origin === 'external' && !c.adopted_at ? ' · externally live, not internally approved' : !['approved', 'ready', 'published'].includes(c.status) ? ` · ${words(c.status).toLowerCase()}, not approved` : ''}</span></li>
                ))}
              </ul>
            ) : <p className="mt-1 text-[var(--color-muted)]">No launch is dated.</p>}
          </div>
        </div>
      </Panel>
    ),

    counters: (
      <dl key="counters" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {([
          ['Active clients', clients.filter((c) => c.status === 'active').length, '/marketing/clients?status=active', onboarding.length ? `${onboarding.length} onboarding` : undefined],
          ['Published campaigns', campaigns.filter((c) => c.status === 'published').length, '/marketing/campaigns?status=published', 'Recorded as published; delivery is shown under spend'],
          ['Running experiments', experiments.filter((e) => e.status === 'running').length, '/marketing/testing?status=running', undefined],
          ['Creatives in production', inProduction.length, '/marketing/library?status=draft', 'Draft or revision requested'],
          ['Creatives awaiting approval', inReview.length, '/marketing/tasks?view=approvals', undefined],
          ['Upcoming launches', launches.length, '/marketing/calendar?view=agenda', 'Next 14 days'],
        ] as [string, number, string, string | undefined][]).map(([label, value, href, note]) => (
          <Figure key={label} label={label} value={<Link href={href} className="underline decoration-[var(--color-line)] underline-offset-4 hover:decoration-[var(--color-ink)]" aria-label={`${label}: ${value}. Open the list.`}>{fmtCount(value)}</Link>} note={note} />
        ))}
      </dl>
    ),

    spend: (
      <Panel key="spend" title="Advertising spend, last 30 days" note={`${fmtDay(from30, false)} to ${fmtDay(today, false)}. What the ad platform reported, by where the figure came from.`}>
        {delivery.length ? (
          <>
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead><tr><th className={TH}>Client</th><th className={`${TH} text-right`}>Spend</th><th className={TH}>Days with data</th><th className={TH}>Source</th></tr></thead>
                <tbody>
                  {delivery.map(({ client, mine, sources, days }) => (
                    <tr key={client.id}>
                      <td className={TD}><Link href={hrefFor('client', client.id, client.code)} className={LINK}>{client.name}</Link></td>
                      <td className={`${TD} text-right tabular-nums`}>{fmtMoney(sum(mine, 'spend'), client.currency)}</td>
                      <td className={`${TD} tabular-nums`}>{days} of 30</td>
                      <td className={TD}><span className="flex flex-wrap gap-1">{sources.map((s) => <SourceTag key={s} source={s} />)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {clients.length > delivery.length ? (
              <p className="mt-2 text-xs text-[var(--color-muted)]">
                No delivery data in this period for: {clients.filter((c) => !delivery.some((d) => d.client.id === c.id)).map((c) => c.name).join(', ')}. That is missing data, not zero spend.
              </p>
            ) : null}
          </>
        ) : (
          <Empty action={<span className="flex flex-wrap justify-center gap-2"><Link href="/marketing/campaigns/import" className={BUTTON_SMALL}>Import a report</Link><Link href="/marketing/integrations" className={BUTTON_SMALL}>Connect Meta</Link></span>}>
            No delivery data yet — import a report or connect Meta.
          </Empty>
        )}
      </Panel>
    ),

    changes: comparable.length ? (
      <Panel key="changes" title="Recent performance changes" note="Last 7 days against the 7 before. Delivery only: a change here is not a change in enquiries or patients.">
        <ul className="flex flex-col gap-1.5 text-sm">
          {comparable.map(({ client, current, previous }) => (
            <li key={client.id}>
              <Link href={`/marketing/performance?client=${client.code}`} className={LINK}>{client.name}</Link>
              <span className="text-[var(--color-muted)]">
                {' '}— spend {change(sum(current, 'spend'), sum(previous, 'spend'))} ({fmtMoney(sum(current, 'spend'), client.currency)}), impressions {change(sum(current, 'impressions'), sum(previous, 'impressions'))}, clicks {change(sum(current, 'clicks'), sum(previous, 'clicks'))}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    ) : null,

    opportunities: (
      <Panel
        key="opportunities" id="opportunities" title="Top opportunities"
        note={`Things worth doing that nobody has asked for. Ordered by a score that sorts the list; it is not a forecast. ${refreshed[0] ? `Last refreshed ${fmtWhen(refreshed[0].created_at)}.` : 'Not refreshed yet.'}`}
        actions={can('write') ? <form action={refreshOpportunityList}><button type="submit" className={BUTTON_SMALL}>Refresh</button></form> : null}
      >
        {open.length ? (
          <ul className="flex flex-col divide-y divide-[var(--color-line)]">
            {open.map((o) => (
              <li key={o.id} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  {o.href?.startsWith('/marketing') ? <Link href={o.href} className={`${LINK} text-sm font-medium`}>{o.title}</Link> : <span className="text-sm font-medium">{o.title}</span>}
                </div>
                <p className="text-sm text-[var(--color-muted)]">{o.reasoning}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Tag tone={o.origin === 'ai' ? 'wait' : 'quiet'}>{o.origin === 'ai' ? 'AI suggestion — review before acting' : 'Suggested by rules over current records'}</Tag>
                  {can('write') ? (
                    <>
                      <form action={convertOpportunityToTask}><input type="hidden" name="id" value={o.id} /><button type="submit" className={BUTTON_SMALL}>Convert to task</button></form>
                      <form action={approveOpportunity}><input type="hidden" name="id" value={o.id} /><button type="submit" className={BUTTON_SMALL}>Approve</button></form>
                      <form action={deferOpportunity} className="flex items-center gap-1">
                        <input type="hidden" name="id" value={o.id} />
                        <label className="sr-only" htmlFor={`defer-${o.id}`}>Defer until</label>
                        <input id={`defer-${o.id}`} type="date" name="until" required min={addDays(today, 1)} defaultValue={addDays(today, 14)} className={`${INPUT} w-auto py-0.5 text-xs`} />
                        <button type="submit" className={BUTTON_SMALL}>Defer</button>
                      </form>
                      <form action={dismissOpportunity}><input type="hidden" name="id" value={o.id} /><button type="submit" className={BUTTON_DANGER}>Dismiss</button></form>
                    </>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Empty action={can('write') ? <form action={refreshOpportunityList}><button type="submit" className={BUTTON_PRIMARY}>Refresh opportunities</button></form> : undefined}>
            No open opportunities. Refreshing reads the current records (coverage, reviews, experiments, client profiles) and lists what they suggest.
          </Empty>
        )}
        {approved.length ? (
          <div className="mt-4 border-t border-[var(--color-line)] pt-3">
            <h3 className="text-xs font-medium text-[var(--color-muted)]">Approved, not yet a task</h3>
            <ul className="mt-1 flex flex-col gap-1.5 text-sm">
              {approved.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words">{o.title}</span>
                  {can('write') ? <form action={convertOpportunityToTask}><input type="hidden" name="id" value={o.id} /><button type="submit" className={BUTTON_SMALL}>Convert to task</button></form> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Panel>
    ),

    health: (
      <Panel key="health" title="Integration health" note="The latest run of each connector." actions={<Link href="/marketing/integrations" className={BUTTON_SMALL}>Integrations</Link>}>
        {latestRun.size ? (
          <ul className="flex flex-col gap-1.5 text-sm">
            {[...latestRun.values()].map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-medium">{words(r.provider)}</span>
                <StatusTag status={r.status} />
                {r.mode === 'fixture' ? <SourceTag source="fixture" /> : <Tag>Live</Tag>}
                <span className="text-[var(--color-muted)]">{r.finished_at ? `finished ${fmtWhen(r.finished_at)}` : `started ${fmtWhen(r.started_at)}, not finished`}</span>
                {r.status === 'failed' && r.error ? <span className="min-w-0 break-words text-red-800">{r.error.slice(0, 160)}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">No connector has run yet. Until one does, figures come from imported files and manual entry. <Link href="/marketing/integrations" className={LINK}>Set up integrations</Link></p>
        )}
      </Panel>
    ),

    learnings: (
      <Panel key="learnings" title="Recent learnings" actions={<Link href="/marketing/learnings" className={BUTTON_SMALL}>All learnings</Link>}>
        {learnings.length ? (
          <ul className="flex flex-col gap-2 text-sm">
            {learnings.map((l) => (
              <li key={l.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <Link href={hrefFor('learning', l.id)} className={LINK}>{l.title}</Link>
                <StatusTag status={l.status} />
                <Tag title="How much weight the evidence carries">Confidence: {l.confidence}</Tag>
                <span className="text-xs text-[var(--color-muted)]">{clientName(l.client_id) ? `${clientName(l.client_id)} · ` : ''}{fmtDate(l.created_at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">No learnings yet. A learning is written when an experiment is evaluated in the <Link href="/marketing/testing" className={LINK}>Testing lab</Link>.</p>
        )}
      </Panel>
    ),

    activity: (
      <Panel key="activity" title="Recent activity">
        {activity.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {activity.map((a) => {
              const href = linkedHref(a.entity_type, a.entity_id, clients, a.client_id)
              const who = a.actor_kind === 'user' ? (a.actor_id === session.id ? 'You' : a.actor_id ? personOf.get(a.actor_id) ?? ACTORS.user : ACTORS.user) : ACTORS[a.actor_kind]
              return (
                <li key={a.id} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="w-28 shrink-0 text-xs tabular-nums text-[var(--color-muted)]">{fmtWhen(a.created_at)}</span>
                  <span className="min-w-0 break-words">
                    {who}: {href ? <Link href={href} className={LINK}>{describe(a.action)}</Link> : describe(a.action)}
                    {clientName(a.client_id) ? <span className="text-[var(--color-muted)]"> · {clientName(a.client_id)}</span> : null}
                  </span>
                </li>
              )
            })}
          </ul>
        ) : <p className="text-sm text-[var(--color-muted)]">Nothing has been recorded yet. Every change made in the Marketing OS is listed here.</p>}
      </Panel>
    ),
  }

  // What is waiting comes first for everyone. After it the founder reads the business and the director reads the day: same sections, different order.
  const order: Record<View, string[]> = {
    founder: ['attention', 'pipeline', 'clientHealth', 'opportunities', 'counters', 'spend', 'changes', 'learnings', 'health', 'activity'],
    director: ['attention', 'today', 'pipeline', 'clientHealth', 'opportunities', 'counters', 'spend', 'changes', 'health', 'learnings', 'activity'],
  }

  return (
    <>
      {header}
      <Notice error={q.error} ok={q.ok} />
      {order[view].map((key) => sections[key])}
    </>
  )
}
