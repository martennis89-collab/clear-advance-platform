import Link from 'next/link'
import { BUTTON_SMALL, Figure, LINK, Panel, TABLE, TABLE_WRAP, TD, TH, Tag } from '@/components/marketing/ui'
import { cellMatches, readFilters } from '@/app/marketing/matrix/filters'
import { loadMatrix, type Matrix } from '@/lib/marketing/matrix'
import { reconcileSummaries } from '@/lib/marketing/reconcile'
import { list, type Db } from '@/lib/marketing/service'
import type { CellSummary } from '@/lib/marketing/status'
import type { Client } from '@/lib/marketing/types'

/**
 * Two panels the Command Centre and My work share, so a director reads the
 * same numbers in both places: the work pipeline in the order it is worked
 * (produce, approve, test, gather evidence, review), and the clients that
 * have an operational problem a person can fix today. Every number is a link
 * to the list it counts.
 */

const cellsOf = (matrix: Matrix): CellSummary[] => {
  // One concept for one client is one cell, however many angles it serves.
  const seen = new Map<string, CellSummary>()
  for (const t of matrix.treatments) for (const a of t.angles) for (const c of a.concepts) for (const [clientId, cell] of Object.entries(c.cells)) seen.set(`${clientId}:${c.concept.id}`, cell)
  return [...seen.values()]
}
const inView = (cell: CellSummary, view: string) => cellMatches(cell, { ...readFilters({}), view, onCells: true, narrows: true })

export async function WorkPipeline({ db, matrix }: { db: Db; matrix?: Matrix }) {
  const [m, briefs, assets, inReviewBriefs, campaigns, angles, concepts, hooks, items, knowledge, prompts] = await Promise.all([
    matrix ? Promise.resolve(matrix) : loadMatrix(db),
    list<{ id: string }>(db.from('mkt_briefs').select('id').eq('status', 'approved'), 'briefs'),
    list<{ brief_id: string | null; status: string }>(db.from('mkt_assets').select('brief_id, status').in('status', ['draft', 'in_review', 'revision_requested', 'approved', 'ready']), 'assets'),
    list<{ id: string }>(db.from('mkt_briefs').select('id').eq('status', 'in_review'), 'briefs in review'),
    list<{ id: string }>(db.from('mkt_campaigns').select('id').eq('status', 'awaiting_approval'), 'campaigns'),
    list<{ id: string }>(db.from('mkt_angles').select('id').eq('review_state', 'needs_review').eq('archived', false), 'angles'),
    list<{ id: string }>(db.from('mkt_concepts').select('id').eq('review_state', 'needs_review').eq('archived', false), 'concepts'),
    list<{ id: string }>(db.from('mkt_hooks').select('id').eq('review_state', 'needs_review').eq('archived', false), 'hooks'),
    list<{ id: string }>(db.from('mkt_playbook_items').select('id').eq('review_state', 'needs_review').eq('archived', false), 'items'),
    list<{ id: string }>(db.from('mkt_knowledge').select('id').in('status', ['draft', 'in_review']), 'knowledge'),
    list<{ id: string }>(db.from('mkt_prompts').select('id').eq('status', 'draft'), 'prompts'),
  ])
  const made = new Set(assets.map((a) => a.brief_id))
  const cells = cellsOf(m)
  const toMake = briefs.filter((b) => !made.has(b.id)).length
  const planned = cells.filter((c) => c.operational === 'planned').length
  const approvals = assets.filter((a) => a.status === 'in_review').length + inReviewBriefs.length + campaigns.length
  const testing = cells.filter((c) => inView(c, 'testing')).length
  const moreData = cells.filter((c) => inView(c, 'needs_more_data')).length
  const review = angles.length + concepts.length + hooks.length + items.length + knowledge.length + prompts.length

  const figure = (label: string, value: number, href: string, note: string) => (
    <Figure label={label} value={<Link href={href} className="underline decoration-[var(--color-line)] underline-offset-4 hover:decoration-[var(--color-ink)]" aria-label={`${label}: ${value}. Open the list.`}>{value}</Link>} note={note} />
  )
  return (
    <Panel title="Work pipeline" note="In the order the work is done. Concept counts are one concept for one client.">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {figure('Needs producing', toMake + planned, toMake ? '/marketing/studio?status=approved' : '/marketing/matrix?view=planned', `${toMake} approved brief${toMake === 1 ? '' : 's'} with no creative · ${planned} planned concept${planned === 1 ? '' : 's'} with no brief`)}
        {figure('Needs approval', approvals, '/marketing/tasks?view=approvals', 'Creatives and briefs in review, campaign plans awaiting approval')}
        {figure('Testing now', testing, '/marketing/matrix?view=testing', 'Delivery observed or an experiment running')}
        {figure('Needs more data', moreData, '/marketing/matrix?view=needs_more_data', 'Evidence insufficient or inconclusive')}
        {figure('Needs reviewing', review, '/marketing/review', 'Starter content, knowledge and prompts not yet reviewed')}
      </dl>
    </Panel>
  )
}

export async function ClientHealth({ db, clients }: { db: Db; clients: Client[] }) {
  const live = clients.filter((c) => c.status !== 'archived')
  const [summaries, runs] = await Promise.all([
    reconcileSummaries(db, live),
    list<{ client_id: string | null; provider: string; status: string; mode: string; started_at: string }>(db.from('mkt_sync_runs').select('client_id, provider, status, mode, started_at').order('started_at', { ascending: false }).limit(300), 'sync runs'),
  ])
  const latest = new Map<string, string>()
  for (const r of runs) if (r.client_id && r.mode === 'live' && !latest.has(`${r.client_id}:${r.provider}`)) latest.set(`${r.client_id}:${r.provider}`, r.status)
  const rows = live.map((c) => {
    const s = summaries.get(c.id)!
    const base = `/marketing/clients/${c.code}`
    const problems: [string, string, 'wait' | 'stop'][] = []
    if (c.status === 'onboarding') problems.push(['Onboarding unfinished', `${base}/onboarding?step=${c.onboarding_step}`, 'wait'])
    if (c.kind === 'clinic' && !c.organization_id) problems.push(['No CRM link', `${base}?tab=settings`, 'wait'])
    if (!c.commercial_confirmed && (c.retainer !== null || c.fee_per_booking !== null)) problems.push(['Unconfirmed terms', `${base}?tab=profile#commercial`, 'wait'])
    if (s.unclassified) problems.push([`${s.unclassified} unclassified ad${s.unclassified === 1 ? '' : 's'}`, `/marketing/reconcile/${c.code}?view=unclassified#classify`, 'wait'])
    if (s.unknownStatus) problems.push([`${s.unknownStatus} ad${s.unknownStatus === 1 ? '' : 's'} with unknown status`, `/marketing/reconcile/${c.code}#status`, 'wait'])
    if ([...latest].some(([k, status]) => k.startsWith(`${c.id}:`) && status === 'failed')) problems.push(['Sync failed', '/marketing/integrations', 'stop'])
    return { client: c, problems }
  }).filter((r) => r.problems.length)

  return (
    <Panel title="Clients with operational problems" note="Things that make a client's figures or work unreliable, each a link to where it is fixed." actions={<Link href="/marketing/reconcile" className={BUTTON_SMALL}>Reconciliation</Link>}>
      {rows.length ? (
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead><tr><th className={TH}>Client</th><th className={TH}>Problems</th></tr></thead>
            <tbody>
              {rows.map(({ client, problems }) => (
                <tr key={client.id}>
                  <td className={`${TD} whitespace-nowrap`}><Link href={`/marketing/clients/${client.code}`} className={LINK}>{client.name}</Link></td>
                  <td className={TD}><span className="flex flex-wrap gap-1.5">{problems.map(([label, href, tone]) => <Link key={label} href={href} className="no-underline"><Tag tone={tone}>{label}</Tag></Link>)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-sm text-[var(--color-muted)]">No client has an open operational problem: every clinic is linked to its CRM, terms are confirmed, ads are classified with a known status, and no sync has failed.</p>}
    </Panel>
  )
}
