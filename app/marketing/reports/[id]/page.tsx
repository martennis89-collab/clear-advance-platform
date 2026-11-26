import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { PrintButton } from '@/components/marketing/run-print'
import { BUTTON, BUTTON_PRIMARY, Caveat, EvidenceTag, Field, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TEXTAREA, fmtDate, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { DEFINITIONS, fmtCount, fmtMoney, fmtRate } from '@/lib/marketing/metrics'
import { must } from '@/lib/marketing/service'
import type { EvidenceStatus, Report } from '@/lib/marketing/types'
import { UUID } from '../../campaigns/plan'
import { refreshReport, saveCommentary, setReportStatus } from '../actions'
import { COMMENTARY_FIELDS, readContent, type ReportContent, type ReportRow } from '../build'

export const dynamic = 'force-dynamic'

const SOURCE_WORDS = { manual: 'entered by hand', import: 'imported files', sync: 'synced from Meta' } as const

// In the print view the workspace's own frame is taken away, on screen and on paper, so what is printed is the report and nothing else.
const PRINT_CSS = `
aside, div:has(> #main) > div:first-child { display: none !important; }
#main { max-width: 52rem; }
@media print {
  .no-print { display: none !important; }
  #main { max-width: none; padding: 0; }
  #report { border: 0 !important; padding: 0 !important; }
  #report section, #report tr { break-inside: avoid; }
  body { background: #fff !important; }
}
@page { margin: 16mm; }
`

/**
 * One report. The body (`#report`) is what a clinic reads: it answers nine
 * questions in a fixed order from the figures frozen when the report was drawn
 * up. Around it, on screen only, are the things the team needs: the workflow,
 * the commentary editor and internal notes. Internal notes are never inside
 * the body, so they cannot be printed by accident.
 */
export default async function ReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ print?: string; error?: string; ok?: string }> }) {
  const { id } = await params
  const q = await searchParams
  const { db, can } = await requireMarketing()
  if (!UUID.test(id)) notFound()
  const report = (await must(db.from('mkt_reports').select('*').eq('id', id).maybeSingle(), 'report')) as unknown as Report | null
  if (!report) notFound()
  const content = readContent(report.content)
  const commentary = report.commentary ?? {}
  const print = q.print === '1'
  const href = `/marketing/reports/${report.id}`

  const body = content
    ? <ReportBody report={report} content={content} commentary={commentary} />
    : <article id="report" className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-6 text-sm">This report has no figures stored with it. Return it to draft and refresh its figures.</article>

  if (print) {
    return (
      <>
        <style>{PRINT_CSS}</style>
        <div className="no-print flex flex-wrap items-center gap-2">
          <PrintButton />
          <Link href={href} className={BUTTON}>Back to the report</Link>
          <span className="text-xs text-[var(--color-muted)]">The PDF is produced by your browser&apos;s print dialog: choose &ldquo;Save as PDF&rdquo; as the printer.</span>
        </div>
        {report.status !== 'approved' ? <div className="no-print"><Caveat>This report is {report.status.replace('_', ' ')}, not approved. The printed copy says so at the top.</Caveat></div> : null}
        {body}
      </>
    )
  }

  const step = (key: string, label: string, primary = false) => (
    <form action={setReportStatus}>
      <input type="hidden" name="id" value={report.id} />
      <input type="hidden" name="step" value={key} />
      <button type="submit" className={primary ? BUTTON_PRIMARY : BUTTON}>{label}</button>
    </form>
  )

  return (
    <>
      <PageHeader
        title={report.title}
        crumbs={[['Marketing OS', '/marketing'], ['Reports', '/marketing/reports']]}
        lead={<span className="flex flex-wrap items-center gap-1.5"><StatusTag status={report.status} /> <span>{fmtDate(report.period_from)} to {fmtDate(report.period_to)} · drawn up {fmtWhen(report.created_at)}</span></span>}
        actions={
          <>
            <Link href={`${href}?print=1`} className={BUTTON}>Print view</Link>
            {content?.scope === 'client' ? <a href={`${href}/pdf`} className={BUTTON}>{report.status === 'approved' ? 'Download PDF' : 'Download PDF (draft)'}</a> : null}
            <a href={`${href}/export`} className={BUTTON}>Export figures (CSV)</a>
          </>
        }
      />
      <Notice error={q.error} ok={q.ok} />

      <Panel title="Workflow" note="Nothing on this page sends the report anywhere. Once approved, download the PDF or export the figures and send it yourself.">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {can('write') && report.status === 'draft' ? step('review', 'Send for review', true) : null}
            {can('approve') && (report.status === 'in_review' || report.status === 'draft') ? step('approve', 'Approve', report.status === 'in_review') : null}
            {can('write') && ['in_review', 'approved', 'archived'].includes(report.status) ? step('draft', 'Back to draft') : null}
            {can('write') && report.status !== 'archived' ? step('archive', 'Archive') : null}
            {can('write') && report.status === 'draft' ? (
              <form action={refreshReport}>
                <input type="hidden" name="id" value={report.id} />
                <button type="submit" className={BUTTON}>Refresh figures</button>
              </form>
            ) : null}
          </div>
          <ul className="flex flex-col gap-1 text-xs leading-5 text-[var(--color-muted)]">
            <li>The figures are a snapshot taken {content ? fmtWhen(content.generated_at) : 'never'}. They do not change when the data does; a draft can be refreshed, an approved report cannot.</li>
            <li>Editing the commentary of an approved report returns it to draft, so what is approved is always what was read.</li>
            <li>The PDF is drawn by this application from the frozen figures and the commentary above, never the internal notes; it is produced when downloaded and not stored. Until the report is approved, every page says &ldquo;DRAFT - not approved&rdquo;.</li>
            {!can('approve') && report.status === 'in_review' ? <li>Approving needs the approve permission.</li> : null}
          </ul>
        </div>
      </Panel>

      {body}

      {can('write') && report.status !== 'archived' ? (
        <Panel id="commentary" title="Commentary" note="The words in the report. Written by the team; nothing here is generated.">
          <form action={saveCommentary} className="flex flex-col gap-3">
            <input type="hidden" name="id" value={report.id} />
            <Field label="Report title"><input name="title" defaultValue={report.title} maxLength={200} className={INPUT} /></Field>
            {COMMENTARY_FIELDS.map(([key, label, hint]) => (
              <Field key={key} label={label} hint={hint}>
                <textarea name={key} defaultValue={commentary[key] ?? ''} maxLength={6000} className={TEXTAREA} />
              </Field>
            ))}
            <Field label="Internal notes (never shown in the report, the print view or the export)" hint="For the team only.">
              <textarea name="internal_notes" defaultValue={commentary.internal_notes ?? ''} maxLength={6000} className={TEXTAREA} />
            </Field>
            {report.status === 'approved' || report.status === 'in_review' ? <Caveat>Saving will return this report to draft and withdraw {report.status === 'approved' ? 'its approval' : 'it from review'}.</Caveat> : null}
            <div><button type="submit" className={BUTTON_PRIMARY}>Save commentary</button></div>
          </form>
        </Panel>
      ) : commentary.internal_notes ? (
        <Panel title="Internal notes" note="Not part of the report."><p className="whitespace-pre-wrap text-sm">{commentary.internal_notes}</p></Panel>
      ) : null}
    </>
  )
}

function Question({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="text-sm font-medium"><span className="mr-2 tabular-nums text-[var(--color-muted)]">{n}</span>{title}</h2>
      <div className="flex flex-col gap-1.5 text-sm leading-6">{children}</div>
    </section>
  )
}

const Big = ({ children }: { children: ReactNode }) => <p className="text-2xl font-medium tabular-nums tracking-tight">{children}</p>
const Small = ({ children }: { children: ReactNode }) => <p className="text-xs leading-5 text-[var(--color-muted)]">{children}</p>
const Words = ({ text, empty }: { text?: string; empty: string }) => (text?.trim() ? <p className="whitespace-pre-wrap">{text}</p> : <p className="text-[var(--color-muted)]">{empty}</p>)

const CELL = 'border-b border-[var(--color-line)] px-2 py-1.5 text-left align-top tabular-nums'
const HEAD = `${CELL} text-xs font-medium text-[var(--color-muted)]`

function Rows({ rows, money, first, currencyOf }: { rows: ReportRow[]; money: (v: number | null, currency?: string) => string; first: string; currencyOf?: (r: ReportRow) => string }) {
  const n = (v: number | null) => (v === null ? '—' : fmtCount(v))
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead><tr><th className={HEAD}>{first}</th><th className={HEAD}>Spend</th><th className={HEAD}>Impressions</th><th className={HEAD}>Enquiries</th><th className={HEAD}>Qualified</th><th className={HEAD}>Booked</th><th className={HEAD}>Attended</th><th className={HEAD}>Proceeded</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.name}:${i}`}>
              <td className={`${CELL} break-words`}>{r.name}{r.detail ? <span className="block text-xs text-[var(--color-muted)]">{r.detail}</span> : null}</td>
              <td className={CELL}>{money(r.spend, currencyOf?.(r))}</td><td className={CELL}>{fmtCount(r.impressions)}</td>
              <td className={CELL}>{n(r.leads)}</td><td className={CELL}>{n(r.qualified)}</td><td className={CELL}>{n(r.booked)}</td><td className={CELL}>{n(r.attended)}</td><td className={CELL}>{n(r.won)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ReportBody({ report, content, commentary }: { report: Report; content: ReportContent; commentary: Record<string, string> }) {
  const currency = content.client?.currency ?? 'EUR'
  const money = (v: number | null | undefined, c?: string) => fmtMoney(v ?? null, c ?? currency)
  const m = content.metrics
  const known = content.crm === 'linked'
  const unknown = 'Not available for this period.'
  const of = (key: string) => DEFINITIONS[key]?.of ?? ''
  const learnings = content.experiments.filter((e) => e.learning?.trim())

  return (
    <article id="report" className="flex flex-col gap-6 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5 sm:p-8">
      <header className="flex flex-col gap-1 border-b border-[var(--color-line)] pb-4">
        {report.status !== 'approved' ? <p className="text-xs font-medium uppercase tracking-wide text-amber-800">{report.status === 'archived' ? 'Archived' : 'Draft'} — not approved for sending</p> : null}
        <p className="text-xs uppercase tracking-wide text-[var(--color-muted)]">{content.scope === 'internal' ? 'Internal review, not for clients' : 'Marketing report'}</p>
        <h1 className="text-xl font-medium tracking-tight">{content.client?.name ?? 'All clients'}</h1>
        <p className="text-sm">{fmtDate(content.period.from)} to {fmtDate(content.period.to)}</p>
        <p className="text-xs text-[var(--color-muted)]">Prepared by ClearAdvance · data as of {fmtWhen(content.generated_at)}</p>
      </header>

      {commentary.summary?.trim() ? <p className="whitespace-pre-wrap text-base leading-7">{commentary.summary}</p> : null}

      {content.scope === 'internal' ? (
        <>
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-medium">By client</h2>
            {content.clients.length
              ? <Rows rows={content.clients} money={money} first="Client" currencyOf={(r) => (r as ReportRow & { currency?: string }).currency ?? currency} />
              : <p className="text-sm text-[var(--color-muted)]">There were no active clients when this was drawn up.</p>}
            <Small>Spend by event date; outcomes are all CRM enquiries created in the period for each client. &ldquo;—&rdquo; is not available, not zero. Aggregate counts only.</Small>
          </section>
          <Question n={1} title="What we learned">
            <Words text={commentary.learned} empty="Not written yet." />
            <Learnings items={learnings} />
          </Question>
          <Question n={2} title="The current bottleneck"><Words text={commentary.bottleneck} empty="Not written yet." /></Question>
          <Question n={3} title="What we are changing next"><Words text={commentary.next_changes} empty="Not written yet." /></Question>
        </>
      ) : (
        <>
          <Question n={1} title="How much was invested">
            <Big>{content.delivery && content.source_counts && content.sources.length ? money(m.spend) : '—'}</Big>
            <Small>
              Advertising spend as the ad platform reported it for the days in the period.
              {content.fees.included && m.total_cost !== null && m.total_cost !== undefined
                ? ` Including agency fees${content.fees.confirmed ? '' : ' (terms on file, not yet confirmed)'}, the total marketing cost was ${money(m.total_cost)}.`
                : ' Agency fees are not included in this figure.'}
              {content.sources.length ? '' : ' No spend data is on file for this period.'}
            </Small>
          </Question>
          <Question n={2} title="How many enquiries">
            <Big>{known ? fmtCount(m.leads) : '—'}</Big>
            <Small>
              {known
                ? `Enquiries recorded in the clinic's system that were created in the period. ${DEFINITIONS.cpl.label}: ${money(m.cpl)} (${of('cpl')}).${content.unattributed && content.unattributed.no_identifier + content.unattributed.unknown_identifier > 0 ? ` ${content.unattributed.no_identifier + content.unattributed.unknown_identifier} of them could not be traced to a specific campaign and are counted here without being assigned to one.` : ''}`
                : unknown}
            </Small>
          </Question>
          <Question n={3} title="How many qualified">
            <Big>{known ? fmtCount(content.outcomes?.qualified) : '—'}</Big>
            <Small>{known ? `${fmtRate(m.qualification_rate)} of enquiries (${of('qualification_rate')}). ${DEFINITIONS.cpql.label}: ${money(m.cpql)}.` : unknown}</Small>
          </Question>
          <Question n={4} title="Consultations booked">
            <Big>{known ? fmtCount(m.booked) : '—'}</Big>
            <Small>{known ? `${fmtRate(m.booking_rate)} of enquiries (${of('booking_rate')}). ${DEFINITIONS.cpb.label}: ${money(m.cpb)}.` : unknown}</Small>
          </Question>
          <Question n={5} title="Consultations attended">
            <Big>{known ? fmtCount(m.attended) : '—'}</Big>
            <Small>{known ? `${fmtRate(m.attendance_rate)} of booked consultations (${of('attendance_rate')}). ${DEFINITIONS.cpa.label}: ${money(m.cpa)}.` : unknown}</Small>
          </Question>
          <Question n={6} title="Patients who proceeded, where known">
            <Big>{known ? fmtCount(m.won) : '—'}</Big>
            <Small>
              {known
                ? `Enquiries from this period recorded as having accepted treatment so far: ${fmtRate(m.acceptance_rate)} of attended consultations. Contracted treatment value recorded: ${fmtMoney(m.contracted ?? null, content.outcomes?.currency ?? currency)} (contracted, not collected; collected revenue is not tracked). Decisions that have not been recorded are unknown, not counted as "did not proceed".`
                : unknown}
            </Small>
            {content.maturity ? <Small>{content.maturity}</Small> : null}
          </Question>
          <Question n={7} title="What we learned">
            <Words text={commentary.learned} empty="Not written yet." />
            <Learnings items={learnings} />
          </Question>
          <Question n={8} title="The current bottleneck">
            <Words text={commentary.bottleneck} empty={content.bottleneck ? '' : 'Not written yet.'} />
            {content.bottleneck ? <Small>From the figures: the {content.bottleneck.stage} stage is below the level we expect. {content.bottleneck.text}</Small> : null}
          </Question>
          <Question n={9} title="What we are changing next"><Words text={commentary.next_changes} empty="Not written yet." /></Question>

          {content.campaigns.length ? (
            <section className="flex flex-col gap-2">
              <h2 className="text-sm font-medium">Campaigns</h2>
              <Rows rows={content.campaigns} money={money} first="Campaign" />
            </section>
          ) : null}
          {content.creatives.length ? (
            <section className="flex flex-col gap-2">
              <h2 className="text-sm font-medium">Creative concepts</h2>
              <Rows rows={content.creatives} money={money} first="Concept" />
              <Small>In the campaign and concept tables an enquiry is counted only where it can be traced to the exact ad or campaign, so these rows can add up to less than the totals above. Differences between concepts describe what was shown and what followed; the platform chose who saw which ad, so they are not a controlled comparison.</Small>
            </section>
          ) : null}
          {content.experiments.length ? (
            <section className="flex flex-col gap-2">
              <h2 className="text-sm font-medium">Tests completed in the period</h2>
              <ul className="flex flex-col gap-3 text-sm leading-6">
                {content.experiments.map((e) => (
                  <li key={e.id} className="flex flex-col gap-0.5">
                    <p className="flex flex-wrap items-center gap-1.5 font-medium">{e.title} {e.evidence_status ? <EvidenceTag status={e.evidence_status as EvidenceStatus} /> : null}</p>
                    <Small>{e.design === 'controlled' ? 'Controlled test' : 'Observational (the platform chose who saw which ad; not an A/B test)'} · confidence {e.confidence ?? 'not recorded'}</Small>
                    {e.result ? <p className="whitespace-pre-wrap">{e.result}</p> : null}
                    {e.variants.length ? (
                      <Small>{e.variants.map((v) => `${v.label}${v.is_control ? ' (control)' : ''}: ${money(v.spend)}, ${v.leads === null ? 'outcomes not available' : `${v.leads} enquiries, ${v.qualified} qualified, ${v.booked} booked`}`).join(' · ')}</Small>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}

      <footer className="flex flex-col gap-1 border-t border-[var(--color-line)] pt-4 text-xs leading-5 text-[var(--color-muted)]">
        <p className="font-medium">About these figures</p>
        <p>
          Data as of {fmtWhen(content.generated_at)}. Spend, impressions and clicks are counted on the day they happened{content.sources.length ? ` (${content.sources.map((s) => SOURCE_WORDS[s]).join(' and ')}; latest day on file ${fmtDate(content.latest_day)})` : ''}. Enquiries and everything after them are counted for enquiries created in the period, whenever their outcome was recorded.
        </p>
        {content.campaigns_active.length ? <p>Campaigns in the period: {content.campaigns_active.map((c) => c.name).join(', ')}.</p> : null}
        {content.warnings.map((w) => <p key={w}>{w}</p>)}
        {content.scope === 'internal' && content.maturity ? <p>{content.maturity}</p> : null}
        <p>&ldquo;—&rdquo; means a figure is not available. It never means zero.</p>
      </footer>
    </article>
  )
}

function Learnings({ items }: { items: ReportContent['experiments'] }) {
  if (!items.length) return null
  return (
    <ul className="list-disc pl-5">
      {items.map((e) => <li key={e.id}>{e.learning} <span className="text-xs text-[var(--color-muted)]">(from the test &ldquo;{e.title}&rdquo;; {e.design === 'controlled' ? 'controlled' : 'observational'}, confidence {e.confidence ?? 'not recorded'})</span></li>)}
    </ul>
  )
}
