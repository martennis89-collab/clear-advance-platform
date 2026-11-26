import Link from 'next/link'
import { BUTTON, BUTTON_PRIMARY, Caveat, Empty, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TH, fmtDate, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import type { Client, Report } from '@/lib/marketing/types'
import { generateReport } from './actions'

export const dynamic = 'force-dynamic'

const KINDS: [string, string][] = [['weekly', 'Weekly'], ['monthly', 'Monthly'], ['custom', 'Custom'], ['internal', 'Internal']]
const STATUSES = ['draft', 'in_review', 'approved', 'archived']

/**
 * Every report drawn up, newest first: this list is the report history. A
 * report is a frozen snapshot with the team's commentary; it is drafted here,
 * approved here and sent by a person, never by this application.
 */
export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ client?: string; kind?: string; status?: string; new?: string; error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can } = await requireMarketing()
  const clients = await list<Client>(db.from('mkt_clients').select('*').order('name'), 'clients')
  const chosen = clients.find((c) => c.code === q.client) ?? null
  const kind = KINDS.find(([key]) => key === q.kind)?.[0]
  const status = STATUSES.find((s) => s === q.status)

  let query = db.from('mkt_reports').select('id, client_id, kind, title, period_from, period_to, status, created_at, updated_at').order('created_at', { ascending: false }).limit(300)
  if (chosen) query = query.eq('client_id', chosen.id)
  if (kind) query = query.eq('kind', kind)
  if (status) query = query.eq('status', status)
  else query = query.neq('status', 'archived')
  const reports = await list<Omit<Report, 'content' | 'commentary' | 'approved_by'>>(query, 'reports')
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const filtered = Boolean(chosen || kind || status)
  const newHref = `/marketing/reports?new=1${chosen ? `&client=${chosen.code}` : ''}`

  return (
    <>
      <PageHeader
        title="Reports"
        lead="Client reports and internal reviews, each a snapshot of the figures on the day it was drawn up. Nothing is sent from here, ever: a person prints or exports a report and sends it."
        crumbs={[['Marketing OS', '/marketing']]}
        actions={can('write') ? <Link href={newHref} className={BUTTON_PRIMARY}>Generate draft</Link> : null}
      />
      <Notice error={q.error} ok={q.ok} />

      {q.new === '1' && can('write') ? (
        <Panel title="Generate a draft" note="Reads the figures on file now and freezes them into a draft." actions={<Link href="/marketing/reports" className={`${LINK} text-sm`}>Cancel</Link>}>
          <form action={generateReport} className="flex flex-col gap-3">
            <div className={GRID2}>
              <Field label="For">
                <select name="client_id" defaultValue={chosen?.id ?? ''} className={INPUT}>
                  <option value="">All clients (internal cross-client review)</option>
                  {clients.filter((c) => c.status !== 'archived').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="Kind" hint="An internal cross-client report is stored as 'internal' whatever is chosen here.">
                <select name="kind" defaultValue="monthly" className={INPUT}>
                  <option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="custom">Custom</option>
                </select>
              </Field>
              <Field label="First day" hint="Leave both dates empty for the last complete week (weekly) or calendar month (monthly)."><input type="date" name="period_from" className={INPUT} /></Field>
              <Field label="Last day"><input type="date" name="period_to" className={INPUT} /></Field>
              <Field label="Title" wide hint="Optional. Left empty, the client, kind and period are used."><input name="title" maxLength={200} className={INPUT} /></Field>
            </div>
            <Caveat>
              The draft will contain: the funnel figures for the period with their sources, the latest day of delivery data, what is missing, the campaigns active, the experiments completed in the period with their learnings, the current bottleneck, and tables by campaign and by creative concept. Counts only; nothing about any patient. Generating it sends nothing to anyone.
            </Caveat>
            <div><button type="submit" className={BUTTON_PRIMARY}>Generate draft</button></div>
          </form>
        </Panel>
      ) : null}

      <form method="get" className="flex flex-wrap items-end gap-3">
        <Field label="Client">
          <select name="client" defaultValue={chosen?.code ?? ''} className={INPUT}>
            <option value="">All</option>
            {clients.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Kind">
          <select name="kind" defaultValue={kind ?? ''} className={INPUT}>
            <option value="">All kinds</option>
            {KINDS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </Field>
        <Field label="Status">
          <select name="status" defaultValue={status ?? ''} className={INPUT}>
            <option value="">All but archived</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
          </select>
        </Field>
        <button type="submit" className={BUTTON}>Filter</button>
        {filtered ? <Link href="/marketing/reports" className={`${LINK} pb-2 text-sm`}>Clear</Link> : null}
      </form>

      {reports.length ? (
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead><tr><th className={TH}>Report</th><th className={TH}>Client</th><th className={TH}>Kind</th><th className={TH}>Period</th><th className={TH}>Status</th><th className={TH}>Drawn up</th><th className={TH}>Last changed</th></tr></thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td className={TD}><Link href={`/marketing/reports/${r.id}`} className={LINK}>{r.title}</Link></td>
                  <td className={TD}>{r.client_id ? clientOf.get(r.client_id)?.name ?? '—' : 'All clients'}</td>
                  <td className={TD}>{KINDS.find(([key]) => key === r.kind)?.[1] ?? r.kind}</td>
                  <td className={`${TD} whitespace-nowrap`}>{fmtDate(r.period_from)} – {fmtDate(r.period_to)}</td>
                  <td className={TD}><StatusTag status={r.status} /></td>
                  <td className={`${TD} whitespace-nowrap`}>{fmtWhen(r.created_at)}</td>
                  <td className={`${TD} whitespace-nowrap`}>{fmtWhen(r.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty action={can('write') ? <Link href={newHref} className={BUTTON_PRIMARY}>Generate the first draft</Link> : undefined}>
          {filtered ? 'No report matches these filters.' : 'No reports yet. A report answers, for one client and one period: what was invested, what came of it, what we learned and what changes next.'}
        </Empty>
      )}
    </>
  )
}
