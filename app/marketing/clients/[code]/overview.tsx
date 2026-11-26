import Link from 'next/link'
import { Empty, Figure, GRID4, LINK, Panel, StatusTag, Tag, fmtDate } from '@/components/marketing/ui'
import { loadMatrix } from '@/lib/marketing/matrix'
import { reconcileSummaries } from '@/lib/marketing/reconcile'
import { bottleneck, fmtCount, funnelMetrics, sumOutcomes } from '@/lib/marketing/metrics'
import { getSettings, list, type Db } from '@/lib/marketing/service'
import type { CellSummary } from '@/lib/marketing/status'
import type { Client, FunnelRow, Opportunity, Task } from '@/lib/marketing/types'

const WINDOW_DAYS = 90
const IN_PRODUCTION = ['brief_created', 'in_production', 'awaiting_review']

/**
 * The client at a glance. Every number is a count of records that exist; the
 * concept counts come from the same derivation the coverage matrix uses, so
 * the two can never disagree.
 */
export async function OverviewTab({ db, client }: { db: Db; client: Client }) {
  const base = `/marketing/clients/${client.code}`
  const to = new Date()
  const from = new Date(to.getTime() - WINDOW_DAYS * 86_400_000)

  const [tasks, campaigns, experiments, assets, opportunities, matrix, settings, funnel, summaries] = await Promise.all([
    list<Task>(db.from('mkt_tasks').select('*').eq('client_id', client.id).in('status', ['todo', 'doing', 'in_review']).in('priority', ['high', 'urgent']).order('due_date').limit(8), 'tasks'),
    list<{ id: string; name: string }>(db.from('mkt_campaigns').select('id, name').eq('client_id', client.id).eq('status', 'published').order('name'), 'campaigns'),
    list<{ id: string; title: string }>(db.from('mkt_experiments').select('id, title').eq('client_id', client.id).eq('status', 'running').order('title'), 'experiments'),
    list<{ id: string }>(db.from('mkt_assets').select('id').eq('client_id', client.id).eq('status', 'in_review'), 'assets'),
    list<Opportunity>(db.from('mkt_opportunities').select('*').eq('client_id', client.id).eq('status', 'open').order('score', { ascending: false }).limit(5), 'opportunities'),
    loadMatrix(db, { clientId: client.id }),
    getSettings(db),
    client.organization_id
      ? db.rpc('mkt_funnel', { p_org: client.organization_id, p_from: from.toISOString(), p_to: to.toISOString() })
      : Promise.resolve({ data: null, error: null }),
    reconcileSummaries(db, [client]),
  ])
  const rec = summaries.get(client.id)!
  const recOpen = rec.unclassified + rec.unknownStatus + rec.assetsNoConcept

  // A concept that serves two angles is one concept.
  const cells = new Map<string, CellSummary>()
  for (const t of matrix.treatments) for (const a of t.angles) for (const c of a.concepts) {
    const cell = c.cells[client.id]
    if (cell) cells.set(`${t.treatment.id}:${c.concept.id}`, cell)
  }
  const all = [...cells.values()]
  const inProduction = all.filter((c) => IN_PRODUCTION.includes(c.operational)).length
  const testing = all.filter((c) => c.runningExperiments > 0).length
  const untested = all.filter((c) => c.applicability === 'applicable' && c.operational === 'not_planned').length

  const outcomes = funnel.data ? sumOutcomes(funnel.data as FunnelRow[]) : null
  const metrics = outcomes ? funnelMetrics({ spend: 0, impressions: 0, reach: null, clicks: 0, landingViews: null, platformLeads: null }, outcomes) : null
  const found = metrics ? bottleneck(metrics, settings.thresholds) : null
  const minLeads = settings.thresholds.min_leads_for_quality ?? 10

  return (
    <div className="flex flex-col gap-4">
      <p className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded border px-3 py-2 text-sm ${recOpen ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-[var(--color-line)] bg-[var(--color-panel)]'}`}>
        <span className="font-medium">Reconciliation</span>
        <span>
          {rec.ads
            ? `${Math.round((rec.share ?? 0) * 100)}% of ${rec.ads} ads classified with a known status · ${rec.unclassified} without a concept · ${rec.unknownStatus} with unknown status · ${rec.assetsNoConcept} creatives without a concept`
            : `No ads on file yet${rec.assetsNoConcept ? ` · ${rec.assetsNoConcept} creatives without a concept` : ''}. Bring in what this client already ran.`}
        </span>
        <Link href={`/marketing/reconcile/${client.code}`} className={LINK}>Open reconciliation</Link>
      </p>
      <dl className={GRID4}>
        <Figure label="Published campaigns" value={campaigns.length} note={<Link href={`${base}?tab=work#campaigns`} className={LINK}>See campaigns</Link>} />
        <Figure label="Running experiments" value={experiments.length} note={<Link href={`${base}?tab=work#experiments`} className={LINK}>See experiments</Link>} />
        <Figure label="Creatives awaiting approval" value={assets.length} note={<Link href={`${base}?tab=work#assets`} className={LINK}>See creatives</Link>} />
        <Figure label="Open high-priority tasks" value={tasks.length >= 8 ? '8+' : tasks.length} />
        <Figure label="Concepts in production" value={inProduction} note="Brief written, creative being made or awaiting review" />
        <Figure label="Concepts testing now" value={testing} note="With a running experiment" />
        <Figure label="Untested opportunities" value={untested} note="Applicable concepts never planned" />
        <Figure label="Concepts inherited" value={all.length} note={<Link href={`${base}?tab=matrix`} className={LINK}>Open the matrix</Link>} />
      </dl>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Current priorities" note="Open tasks marked high or urgent.">
          {tasks.length === 0 ? (
            <Empty action={<Link href="/marketing/tasks" className={LINK}>Open tasks</Link>}>No open high-priority task for this client.</Empty>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--color-line)] text-sm">
              {tasks.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                  <Link href={`/marketing/tasks?task=${t.id}`} className={LINK}>{t.title}</Link>
                  <span className="flex items-center gap-1.5 text-xs text-[var(--color-muted)]">
                    {t.priority === 'urgent' ? <Tag tone="stop">Urgent</Tag> : <Tag tone="wait">High</Tag>}
                    <StatusTag status={t.status} />
                    {t.due_date ? `due ${fmtDate(t.due_date)}` : 'no due date'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Recommended next actions" note="Open opportunities for this client, highest score first. Each is a suggestion with its reasoning, not an action taken.">
          {opportunities.length === 0 ? (
            <Empty action={<Link href="/marketing#opportunities" className={LINK}>Open the Command Centre</Link>}>No open opportunity for this client. Opportunities are computed from the records on the Command Centre.</Empty>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--color-line)] text-sm">
              {opportunities.map((o) => (
                <li key={o.id} className="py-2 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {o.href?.startsWith('/marketing') ? <Link href={o.href} className={`${LINK} font-medium`}>{o.title}</Link> : <span className="font-medium">{o.title}</span>}
                    {o.origin === 'ai' ? <Tag tone="info">AI suggestion</Tag> : null}
                  </div>
                  {o.reasoning ? <p className="mt-0.5 text-xs text-[var(--color-muted)]">{o.reasoning}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Bottleneck" note={`From CRM counts for enquiries that arrived in the last ${WINDOW_DAYS} days. Later stages of recent enquiries are still being recorded.`}>
          {!client.organization_id ? (
            <p className="text-sm text-[var(--color-muted)]">Cannot be computed: this client is not linked to a CRM organisation. <Link href={`${base}?tab=settings`} className={LINK}>Link one in Settings</Link></p>
          ) : funnel.error || !outcomes ? (
            <p className="text-sm text-[var(--color-muted)]">Cannot be computed: the enquiry counts could not be read.</p>
          ) : found ? (
            <div className="text-sm">
              <p><Tag tone="wait">{found.stage.charAt(0).toUpperCase() + found.stage.slice(1)}</Tag></p>
              <p className="mt-2">{found.text}</p>
              <p className="mt-2 text-xs text-[var(--color-muted)]">Based on {fmtCount(outcomes.leads)} enquiries: {fmtCount(outcomes.qualified)} qualified, {fmtCount(outcomes.booked)} booked, {fmtCount(outcomes.attended)} attended, {fmtCount(outcomes.won)} accepted treatment.</p>
            </div>
          ) : outcomes.leads < minLeads ? (
            <p className="text-sm text-[var(--color-muted)]">Nothing can be said yet: {fmtCount(outcomes.leads)} {outcomes.leads === 1 ? 'enquiry' : 'enquiries'} in the window, and at least {minLeads} are needed before a stage is judged.</p>
          ) : (
            <p className="text-sm text-[var(--color-muted)]">No stage is below its configured floor, on {fmtCount(outcomes.leads)} enquiries.</p>
          )}
        </Panel>

        <Panel title="Running now">
          {campaigns.length + experiments.length === 0 ? (
            <p className="text-sm text-[var(--color-muted)]">No published campaign and no running experiment.</p>
          ) : (
            <ul className="flex flex-col gap-1.5 text-sm">
              {campaigns.map((c) => <li key={c.id}><Tag tone="good">Campaign</Tag> <Link href={`/marketing/campaigns/${c.id}`} className={LINK}>{c.name}</Link></li>)}
              {experiments.map((e) => <li key={e.id}><Tag tone="info">Experiment</Tag> <Link href={`/marketing/testing/${e.id}`} className={LINK}>{e.title}</Link></li>)}
            </ul>
          )}
          <p className="mt-3 text-xs text-[var(--color-muted)]">A published campaign is one recorded as published here (or seen running at Meta). Whether its ads are delivering is shown per ad on the campaign page.</p>
        </Panel>
      </div>
    </div>
  )
}
