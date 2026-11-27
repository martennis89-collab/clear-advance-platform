import Link from 'next/link'
import { ApplicabilityTag, BUTTON, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Empty, EvidenceTag, Field, INPUT, LINK, Notice, OperationalTag, PageHeader, Panel, TABLE, TABLE_WRAP, TD, TH, Tag, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { loadMatrix } from '@/lib/marketing/matrix'
import { list } from '@/lib/marketing/service'
import type { CellSummary } from '@/lib/marketing/status'
import { APPLICABILITY_LABELS, AWARENESS, EVIDENCE_LABELS, OPERATIONAL_LABELS, type PlaybookItem } from '@/lib/marketing/types'
import { QUICK_VIEWS, VIEWS, applyFilters, cellMatches, queryOf, quickViewHref, readFilters, str, type MatrixQuery } from './filters'

export const dynamic = 'force-dynamic'

const STICKY = 'sticky left-0 z-10 bg-[var(--color-panel)] border-r border-[var(--color-line)] w-40 min-w-40 max-w-40 sm:w-64 sm:min-w-64 sm:max-w-64'
const PRODUCTION = ['brief_created', 'in_production', 'awaiting_review', 'approved', 'ready_to_publish']

function Counts({ cell }: { cell: CellSummary }) {
  return (
    <span className="mt-1 block whitespace-nowrap text-[11px] leading-4 tabular-nums text-[var(--color-muted)]" title="Creatives · ads delivering · completed experiments · last tested">
      {cell.creatives} cr · {cell.activeAds} ad · {cell.completedExperiments} exp · {cell.lastTested ? fmtDate(cell.lastTested) : 'never tested'}
    </span>
  )
}

function CellTags({ cell }: { cell: CellSummary }) {
  return (
    <span className="flex flex-col items-start gap-1">
      <OperationalTag status={cell.operational} manual={cell.manual.operational} />
      <EvidenceTag status={cell.evidence} manual={cell.manual.evidence} />
      {cell.applicability !== 'applicable' ? <ApplicabilityTag status={cell.applicability} reason={cell.applicabilityReason} /> : null}
    </span>
  )
}

/**
 * The creative coverage matrix: one treatment at a time, its angles and
 * concepts down, the clients that market it across. All state is in the URL,
 * so a filtered view is a link, the page works without scripts, and the
 * export downloads exactly what is shown.
 */
export default async function MatrixPage({ searchParams }: { searchParams: Promise<MatrixQuery> }) {
  const q = await searchParams
  const { db } = await requireMarketing()
  const f = readFilters(q)
  const matrix = await loadMatrix(db)
  const { treatments, treatment, columns, angles } = applyFilters(matrix, f)

  const header = (
    <PageHeader
      title="Coverage matrix"
      lead="Which angles and concepts each client has planned, made, run and tested. Every cell is derived from the briefs, creatives, ads and experiments linked to that concept for that client."
      crumbs={[['Marketing OS', '/marketing']]}
      actions={treatment ? <a href={`/marketing/matrix/export${queryOf(q, { open: null, concepts: null })}`} className={BUTTON_SMALL}>Export CSV</a> : null}
    />
  )

  if (!treatment) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <Notice error={str(q.error)} ok={str(q.ok)} />
        <Empty action={<Link href="/marketing/clients" className={LINK}>Open clients</Link>}>
          Nothing to show yet. The matrix has a column for every client that has a treatment assigned, and no client has one. Assign a treatment during onboarding or on a client&apos;s Treatments tab.
        </Empty>
      </div>
    )
  }

  const personas = await list<PlaybookItem>(db.from('mkt_playbook_items').select('*').eq('playbook_id', treatment.playbook.id).eq('kind', 'persona').eq('archived', false).order('sort'), 'personas')
  const expandAll = str(q.concepts) === '1' || f.narrows
  const openSet = new Set(str(q.open).split(',').filter(Boolean))
  const toggle = (id: string) => {
    const next = new Set(openSet)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return `/marketing/matrix${queryOf(q, { open: [...next].join(',') || null })}#a-${id}`
  }
  const shownConcepts = new Set(angles.flatMap((a) => a.concepts.map((c) => c.concept.id))).size
  const filtered = f.narrows || Boolean(f.client)

  // One row of preset views per client, generated from the clients that have a column. A client's links open the first treatment it markets, and each says how many concepts it would show.
  const quick = [...new Map([...treatments].reverse().flatMap((t) => t.columns.map((col) => [col.client.id, { client: col.client, treatment: t }] as const))).values()]
    .sort((a, b) => a.client.name.localeCompare(b.client.name))
    .map(({ client, treatment: t }) => {
      const cells = [...new Map(t.angles.flatMap((a) => a.concepts.map((c) => [c.concept.id, c.cells[client.id]] as const))).values()].filter((c): c is CellSummary => Boolean(c))
      const n = (view: string) => cells.filter((c) => cellMatches(c, { ...readFilters({}), view, onCells: true, narrows: true })).length
      return { client, treatment: t, counts: Object.fromEntries(QUICK_VIEWS.map(([view]) => [view, n(view)])) }
    })

  return (
    <div className="flex flex-col gap-4">
      {header}
      <Notice error={str(q.error)} ok={str(q.ok)} />

      {quick.length ? (
        <details open={quick.length <= 6} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-2.5 text-sm">
          <summary className="cursor-pointer font-medium">Quick views per client</summary>
          <ul className="mt-2 flex flex-col divide-y divide-[var(--color-line)]">
            {quick.map(({ client, treatment: t, counts }) => (
              <li key={client.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-1.5">
                <span className="w-full font-medium sm:w-44 sm:shrink-0">{client.name} <span className="text-xs font-normal text-[var(--color-muted)]">{t.treatment.code}</span></span>
                {QUICK_VIEWS.map(([view, label]) => {
                  const active = f.view === view && f.client === client.code && treatment.treatment.id === t.treatment.id
                  return (
                    <Link key={view} href={quickViewHref(client.code, view, t.treatment.code)} aria-current={active ? 'page' : undefined} className={`${LINK} text-xs ${active ? 'font-medium text-[var(--color-ink)]' : ''}`}>
                      {label} <span className="tabular-nums text-[var(--color-muted)]">({counts[view]})</span>
                    </Link>
                  )
                })}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11px] leading-4 text-[var(--color-muted)]">Counts are concepts of that treatment for that client. &ldquo;Needs more data&rdquo; is insufficient data or inconclusive evidence; &ldquo;Produce next&rdquo; is applicable and not planned, in angle priority order.</p>
        </details>
      ) : null}

      <nav aria-label="Treatment" className="-mb-px flex gap-1 overflow-x-auto border-b border-[var(--color-line)]">
        {treatments.map((t) => {
          const active = t.treatment.id === treatment.treatment.id
          return (
            <Link
              key={t.treatment.id}
              // Personas and open angles belong to one playbook, so they do not follow to another treatment.
              href={`/marketing/matrix${queryOf(q, { treatment: t.treatment.code, persona: null, open: null })}`}
              aria-current={active ? 'page' : undefined}
              className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${active ? 'border-[var(--color-accent)] font-medium text-[var(--color-ink)]' : 'border-transparent text-[var(--color-muted)] hover:text-[var(--color-ink)]'}`}
            >
              {t.treatment.name} <span className="text-xs text-[var(--color-muted)]">({t.columns.length})</span>
            </Link>
          )
        })}
      </nav>

      <form method="get" className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3">
        <input type="hidden" name="treatment" value={treatment.treatment.code} />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-5">
          <Field label="View">
            <select name="view" defaultValue={f.view} className={INPUT}>
              <option value="">Everything</option>
              {VIEWS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </Field>
          <Field label="Client">
            <select name="client" defaultValue={f.client} className={INPUT}>
              <option value="">All clients</option>
              {treatment.columns.map((c) => <option key={c.client.id} value={c.client.code}>{c.client.name}</option>)}
            </select>
          </Field>
          <Field label="Operational status">
            <select name="op" defaultValue={f.op} className={INPUT}>
              <option value="">Any</option>
              {Object.entries(OPERATIONAL_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Evidence status">
            <select name="ev" defaultValue={f.ev} className={INPUT}>
              <option value="">Any</option>
              {Object.entries(EVIDENCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Applicability">
            <select name="app" defaultValue={f.app} className={INPUT}>
              <option value="">Any</option>
              {Object.entries(APPLICABILITY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Awareness level">
            <select name="awareness" defaultValue={f.awareness ? String(f.awareness) : ''} className={INPUT}>
              <option value="">Any</option>
              {Object.entries(AWARENESS).map(([k, v]) => <option key={k} value={k}>{k}. {v}</option>)}
            </select>
          </Field>
          <Field label="Persona">
            <select name="persona" defaultValue={f.persona} className={INPUT}>
              <option value="">Any</option>
              {personas.map((p) => <option key={p.id} value={p.code}>{p.title}</option>)}
            </select>
          </Field>
          <Field label="Search angles and concepts">
            <input name="q" type="search" defaultValue={f.q} className={INPUT} />
          </Field>
          <label className="flex items-center gap-2 self-end pb-1.5 text-sm">
            <input type="checkbox" name="concepts" value="1" defaultChecked={str(q.concepts) === '1'} />
            Show concepts
          </label>
          <div className="flex items-end gap-2">
            <button type="submit" className={BUTTON_PRIMARY}>Apply</button>
            <Link href={`/marketing/matrix?treatment=${treatment.treatment.code}`} className={BUTTON}>Reset</Link>
          </div>
        </div>
        {f.view ? <p className="mt-2 text-xs text-[var(--color-muted)]">View &ldquo;{VIEWS.find(([k]) => k === f.view)?.[1]}&rdquo;: {VIEWS.find(([k]) => k === f.view)?.[2].toLowerCase()}. A concept is shown when it is so for at least one shown client; the other clients&apos; cells are dimmed.</p> : null}
      </form>

      <Panel title="Angles by state, per client" note="All angles of this treatment, whatever the filters. An angle takes the furthest-along operational status and the strongest evidence among its concepts.">
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>Client</th>
                <th className={`${TH} text-right`}>Angles</th>
                <th className={`${TH} text-right`}>Active delivery</th>
                <th className={`${TH} text-right`}>Published, not delivering</th>
                <th className={`${TH} text-right`}>In production</th>
                <th className={`${TH} text-right`}>Planned</th>
                <th className={`${TH} text-right`}>Not planned</th>
                <th className={`${TH} text-right`}>Validated</th>
                <th className={`${TH} text-right`}>Promising</th>
                <th className={`${TH} text-right`}>Untested</th>
              </tr>
            </thead>
            <tbody>
              {columns.map((col) => {
                const cells = treatment.angles.map((a) => a.cells[col.client.id]).filter((c): c is CellSummary => Boolean(c))
                const n = (test: (c: CellSummary) => boolean) => cells.filter(test).length
                return (
                  <tr key={col.ct.id}>
                    <td className={TD}><Link href={`/marketing/clients/${col.client.code}?tab=matrix`} className={LINK}>{col.client.name}</Link></td>
                    <td className={`${TD} text-right tabular-nums`}>{cells.length}</td>
                    <td className={`${TD} text-right tabular-nums`}>{n((c) => c.operational === 'active_delivery')}</td>
                    <td className={`${TD} text-right tabular-nums`}>{n((c) => c.operational === 'published')}</td>
                    <td className={`${TD} text-right tabular-nums`}>{n((c) => PRODUCTION.includes(c.operational))}</td>
                    <td className={`${TD} text-right tabular-nums`}>{n((c) => c.operational === 'planned')}</td>
                    <td className={`${TD} text-right tabular-nums`}>{n((c) => c.operational === 'not_planned')}</td>
                    <td className={`${TD} text-right tabular-nums`}>{n((c) => c.evidence === 'validated')}</td>
                    <td className={`${TD} text-right tabular-nums`}>{n((c) => c.evidence === 'promising')}</td>
                    <td className={`${TD} text-right tabular-nums`}>{n((c) => c.evidence === 'untested')}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-2.5 text-sm">
        <summary className="cursor-pointer font-medium">Legend: three statuses, all derived from linked records</summary>
        <div className="mt-2 flex flex-col gap-2 text-[var(--color-muted)]">
          <p>Nobody types a status into a cell. Each follows from the records linked to that concept for that client, so the matrix cannot drift from what exists. The three are separate answers and are never merged into one.</p>
          <p className="flex flex-wrap items-center gap-1.5"><OperationalTag status="active_delivery" /> <span><span className="text-[var(--color-ink)]">Operational</span>: what is being done, from briefs, creatives and ads. Published is not active delivery; delivery has to have been observed.</span></p>
          <p className="flex flex-wrap items-center gap-1.5"><EvidenceTag status="promising" /> <span><span className="text-[var(--color-ink)]">Evidence</span>: what testing has shown, from evaluated experiments. A good result older than {matrix.staleDays} days needs retesting.</span></p>
          <p className="flex flex-wrap items-center gap-1.5"><ApplicabilityTag status="requires_review" /> <span><span className="text-[var(--color-ink)]">Applicability</span>: whether the concept suits the client. Shown in a cell only when it is not simply applicable; hover it for the reason.</span></p>
          <p>Under the tags: creatives (cr) · ads delivering now (ad) · completed experiments (exp) · date last tested. A tag ending in * was set by hand, with a reason recorded on the cell&apos;s page. An angle row summarises its concepts.</p>
        </div>
      </details>

      <p className="text-xs text-[var(--color-muted)]">
        {angles.length} of {treatment.angles.length} angles, {shownConcepts} concepts{filtered ? ' match the filters' : ''}. Playbook: <Link href={`/marketing/playbooks/${treatment.treatment.code}`} className={LINK}>{treatment.playbook.title}</Link>{treatment.playbook.maturity === 'starter' ? ' (starter content, needs review)' : ''}.
      </p>

      {angles.length === 0 ? (
        <Empty action={<Link href={`/marketing/matrix?treatment=${treatment.treatment.code}`} className={LINK}>Reset the filters</Link>}>No angle or concept matches these filters.</Empty>
      ) : (
        <div className={TABLE_WRAP}>
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th scope="col" className={`${TH} ${STICKY}`}>Angle / concept</th>
                {columns.map((col) => (
                  <th key={col.ct.id} scope="col" className={`${TH} min-w-40 normal-case tracking-normal`}>
                    <Link href={`/marketing/clients/${col.client.code}?tab=matrix`} className={`${LINK} text-[var(--color-ink)]`}>{col.client.name}</Link>
                    <span className="block font-normal">playbook v{col.ct.playbook_version}{col.ct.status !== 'active' ? ` · ${col.ct.status}` : ''}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {angles.map(({ angle: a, concepts }) => {
                const open = expandAll || openSet.has(a.angle.id)
                return [
                  <tr key={a.angle.id} id={`a-${a.angle.id}`} className="scroll-mt-4">
                    <th scope="row" className={`${TD} ${STICKY} text-left font-normal`}>
                      <span className={CODE}>{a.angle.code}</span>
                      <span className="mt-0.5 block break-words font-medium">{a.angle.title}</span>
                      {expandAll ? (
                        <span className="mt-0.5 block text-xs text-[var(--color-muted)]">{concepts.length} {concepts.length === 1 ? 'concept' : 'concepts'}</span>
                      ) : concepts.length ? (
                        <Link href={toggle(a.angle.id)} className={`mt-0.5 block text-xs ${LINK}`}>{open ? 'Hide' : 'Show'} {concepts.length} {concepts.length === 1 ? 'concept' : 'concepts'}</Link>
                      ) : (
                        <span className="mt-0.5 block text-xs text-[var(--color-muted)]">No concepts yet</span>
                      )}
                    </th>
                    {columns.map((col) => {
                      const cell = a.cells[col.client.id]
                      return (
                        <td key={col.ct.id} className={`${TD} bg-[var(--color-page)]`}>
                          {cell && concepts.length ? <><CellTags cell={cell} /><Counts cell={cell} /></> : <span className="text-xs text-[var(--color-muted)]">—</span>}
                        </td>
                      )
                    })}
                  </tr>,
                  ...(open ? concepts.map((c) => (
                    <tr key={`${a.angle.id}:${c.concept.id}`}>
                      <th scope="row" className={`${TD} ${STICKY} pl-5 text-left font-normal`}>
                        <span className={CODE}>{c.concept.code}</span>
                        <span className="mt-0.5 block break-words">{c.concept.title}</span>
                        {!c.primary ? <span className="mt-0.5 block text-[11px] text-[var(--color-muted)]">also serves this angle</span> : null}
                        {c.concept.client_id ? <span className="mt-0.5 block"><Tag tone="info">One client&apos;s own</Tag></span> : null}
                      </th>
                      {columns.map((col) => {
                        const cell = c.cells[col.client.id]
                        if (!cell) return <td key={col.ct.id} className={TD}><span className="text-xs text-[var(--color-muted)]" title="This concept belongs to another client.">—</span></td>
                        const dim = f.onCells && !cellMatches(cell, f)
                        return (
                          <td key={col.ct.id} className={`${TD} ${dim ? 'opacity-40' : ''}`}>
                            <Link href={`/marketing/matrix/cell?ct=${col.ct.id}&concept=${c.concept.id}`} className="block rounded outline-offset-2 hover:bg-[var(--color-page)]" aria-label={`${c.concept.code} for ${col.client.name}: details`}>
                              <CellTags cell={cell} />
                              <Counts cell={cell} />
                            </Link>
                          </td>
                        )
                      })}
                    </tr>
                  )) : []),
                ]
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
