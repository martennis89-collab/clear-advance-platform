import Link from 'next/link'
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, Caveat, Empty, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import { FORMATS, type Research, type Treatment } from '@/lib/marketing/types'
import { rollbackResearchImport, saveResearch } from './actions'
import { ResearchCsvImport } from './csv-import'
import { IMPORT_FIELDS, MARKETS, PLATFORMS, RESEARCH_KINDS, RESEARCH_STATUSES, platformKey } from './fields'

export const dynamic = 'force-dynamic'

const PAGE = 150

interface Query { country?: string; treatment?: string; platform?: string; status?: string; kind?: string; q?: string; new?: string; import?: string; error?: string; ok?: string }
interface ImportRow { id: string; filename: string | null; status: string; rows_total: number; rows_ok: number; rows_error: number; created_at: string }

/**
 * Competitor and market intelligence: what the team has seen and saved, and
 * what a person made of it. A notebook, not a feed - nothing on this page was
 * collected by the application.
 */
export default async function ResearchPage({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams
  const { db, can } = await requireMarketing()

  const treatments = await list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false).order('sort'), 'treatments')
  const treatment = treatments.find((t) => t.code === q.treatment)
  const status = RESEARCH_STATUSES.find((s) => s === q.status)
  const kind = q.kind && RESEARCH_KINDS[q.kind] ? q.kind : ''
  const country = (q.country ?? '').trim().slice(0, 60)
  const platform = platformKey(q.platform) ?? ''
  // PostgREST reads , ( ) and quotes as syntax inside or(); a search term has no use for them.
  const term = (q.q ?? '').replace(/[,()"'\\%*]/g, ' ').trim().slice(0, 80)

  let query = db.from('mkt_research').select('*').order('created_at', { ascending: false }).limit(PAGE + 1)
  if (country) query = query.ilike('country', country.replace(/[%_\\]/g, ' '))
  if (treatment) query = query.eq('treatment_id', treatment.id)
  if (platform) query = query.eq('platform', platform)
  if (kind) query = query.eq('kind', kind)
  query = status ? query.eq('status', status) : query.neq('status', 'archived')
  // Advertiser, wording, the angle and offer as recorded, the call to action, the Library id, and where the record came from.
  if (term) query = query.or(`advertiser.ilike.%${term}%,headline.ilike.%${term}%,copy.ilike.%${term}%,notes.ilike.%${term}%,angle_note.ilike.%${term}%,offer.ilike.%${term}%,cta.ilike.%${term}%,external_ad_id.ilike.%${term}%,analysis->>related_angles.ilike.%${term}%,analysis->>evidence_source.ilike.%${term}%`)

  const [found, imports] = await Promise.all([
    list<Research>(query, 'research'),
    list<ImportRow>(db.from('mkt_imports').select('id, filename, status, rows_total, rows_ok, rows_error, created_at').eq('kind', 'research').order('created_at', { ascending: false }).limit(8), 'imports'),
  ])
  const rows = found.slice(0, PAGE)
  const treatmentOf = new Map(treatments.map((t) => [t.id, t]))
  const filtered = Boolean(country || treatment || platform || kind || status || term)
  const canWrite = can('write')

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Research"
        lead="Competitor advertising and market observations the team has saved, with a person's reading of each. Only public material, saved by hand or exported from an official source such as a platform's own ad library or API. Nothing here is scraped."
        crumbs={[['Marketing OS', '/marketing']]}
        actions={<>{canWrite ? <><Link href="/marketing/research?new=1#new" className={BUTTON_PRIMARY}>Save a record</Link><Link href="/marketing/research?import=1#import" className={BUTTON}>Import CSV or XLSX</Link></> : null}<a href={`/marketing/research/export?${new URLSearchParams(Object.entries({ country, treatment: treatment?.code ?? '', platform, kind, status: status ?? '', q: term }).filter(([, v]) => v))}`} className={BUTTON}>Export CSV</a></>}
      />
      <Notice error={q.error} ok={q.ok} />
      <Caveat>
        How long an advertisement has run is not evidence that it is profitable: we cannot see anyone else&apos;s spend, enquiries or bookings. Nothing here is a &ldquo;proven winner&rdquo;. A record is a source of hypotheses, to be tested with our own clients before anything is concluded.
      </Caveat>

      {canWrite ? (
        <details id="new" open={q.new === '1'} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">Save a record</summary>
          <form action={saveResearch} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-4">
            <div className={GRID2}>
              <Field label="Kind">
                <select name="kind" defaultValue="competitor_ad" className={INPUT}>{Object.entries(RESEARCH_KINDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
              </Field>
              <Field label="Advertiser"><input name="advertiser" maxLength={200} className={INPUT} /></Field>
              <Field label="Country" hint="Choose a market or type another."><input name="country" list="research-markets" maxLength={60} className={INPUT} /></Field>
              <Field label="Treatment">
                <select name="treatment_id" defaultValue="" className={INPUT}><option value="">Not specific to one</option>{treatments.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
              </Field>
              <Field label="Platform"><input name="platform" list="research-platforms" maxLength={40} className={INPUT} /></Field>
              <Field label="External ad id" hint="The platform's own id for the ad, if it shows one. Stops the same ad being saved twice."><input name="external_ad_id" maxLength={120} className={INPUT} /></Field>
              <Field label="Source link" wide><input name="source_url" type="url" placeholder="https://" className={INPUT} /></Field>
              <Field label="First seen"><input name="first_seen" type="date" className={INPUT} /></Field>
              <Field label="Last seen"><input name="last_seen" type="date" className={INPUT} /></Field>
              <Field label="Still running when last seen">
                <select name="active" defaultValue="" className={INPUT}><option value="">Not known</option><option value="yes">Yes</option><option value="no">No</option></select>
              </Field>
              <Field label="Format">
                <input name="format" list="research-formats" maxLength={80} className={INPUT} />
              </Field>
              <Field label="Headline"><input name="headline" maxLength={300} className={INPUT} /></Field>
              <Field label="Call to action"><input name="cta" maxLength={120} className={INPUT} /></Field>
              <Field label="Copy" wide hint="As it appeared, for reference. It is never reused."><textarea name="copy" rows={4} className={TEXTAREA} /></Field>
              <Field label="Offer" wide><input name="offer" maxLength={300} className={INPUT} /></Field>
              <Field label="Landing page" wide><input name="landing_url" type="url" placeholder="https://" className={INPUT} /></Field>
              <Field label="Notes" wide><textarea name="notes" rows={3} className={TEXTAREA} /></Field>
            </div>
            <p className="text-xs text-[var(--color-muted)]">Save only what is publicly visible. No patient reviews with names, no private messages, nothing behind a login that is not yours to copy.</p>
            <div><button type="submit" className={BUTTON_PRIMARY}>Save the record</button></div>
          </form>
        </details>
      ) : null}

      {canWrite ? (
        <details id="import" open={q.import === '1'} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">Import from a CSV</summary>
          <div className="border-t border-[var(--color-line)] p-4">
            <p className="mb-3 text-xs text-[var(--color-muted)]">For a file you exported yourself from an official source, or a spreadsheet the team kept by hand. The import is previewed first and changes nothing until you confirm.</p>
            <ResearchCsvImport fields={[...IMPORT_FIELDS]} />
          </div>
        </details>
      ) : null}

      <datalist id="research-markets">{MARKETS.map((m) => <option key={m} value={m} />)}</datalist>
      <datalist id="research-platforms">{PLATFORMS.map((p) => <option key={p} value={p} />)}</datalist>
      <datalist id="research-formats">{Object.values(FORMATS).map((f) => <option key={f.token} value={f.label} />)}</datalist>

      <form method="get" className="grid grid-cols-2 gap-2 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3 sm:grid-cols-3 lg:grid-cols-7">
        <label className="col-span-2 flex flex-col gap-1 text-xs text-[var(--color-muted)] sm:col-span-3 lg:col-span-2">
          Search
          <input name="q" defaultValue={term} placeholder="Advertiser, angle, offer, Library id, source…" className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Country
          <input name="country" defaultValue={country} list="research-markets" className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Treatment
          <select name="treatment" defaultValue={treatment?.code ?? ''} className={INPUT}><option value="">All</option>{treatments.map((t) => <option key={t.id} value={t.code}>{t.name}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Platform
          <input name="platform" defaultValue={platform} list="research-platforms" className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Status
          <select name="status" defaultValue={status ?? ''} className={INPUT}><option value="">Open (not archived)</option>{RESEARCH_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Kind
          <select name="kind" defaultValue={kind} className={INPUT}><option value="">All</option>{Object.entries(RESEARCH_KINDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        </label>
        <div className="col-span-2 flex items-end gap-3 sm:col-span-3 lg:col-span-7">
          <button type="submit" className={BUTTON}>Filter</button>
          {filtered ? <Link href="/marketing/research" className={`${LINK} pb-1.5 text-xs`}>Clear</Link> : null}
          <span className="pb-1.5 text-xs text-[var(--color-muted)]">{rows.length} record{rows.length === 1 ? '' : 's'}{found.length > PAGE ? ' shown, the most recent. Narrow the filter to see others.' : ''}</span>
        </div>
      </form>

      {rows.length ? (
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead>
              <tr><th className={TH}>Record</th><th className={TH}>Kind</th><th className={TH}>Country</th><th className={TH}>Treatment</th><th className={TH}>Platform</th><th className={TH}>Seen</th><th className={TH}>Status</th><th className={TH}>Entered</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className={TD}>
                    <Link href={`/marketing/research/${r.id}`} className={`${LINK} font-medium`}>{r.advertiser || r.headline || RESEARCH_KINDS[r.kind]}</Link>
                    {r.advertiser && r.headline ? <span className="mt-0.5 block text-xs text-[var(--color-muted)]">{r.headline.slice(0, 120)}</span> : null}
                  </td>
                  <td className={`${TD} whitespace-nowrap`}>{RESEARCH_KINDS[r.kind] ?? r.kind}</td>
                  <td className={TD}>{r.country ?? '—'}</td>
                  <td className={TD}>{r.treatment_id ? treatmentOf.get(r.treatment_id)?.name ?? '—' : '—'}</td>
                  <td className={TD}>{r.platform ?? '—'}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    {r.first_seen || r.last_seen ? `${fmtDate(r.first_seen)} – ${fmtDate(r.last_seen)}` : '—'}
                    {r.active !== null ? <span className="ml-1"><Tag>{r.active ? 'running when seen' : 'not running'}</Tag></span> : null}
                  </td>
                  <td className={TD}><span className="flex flex-wrap gap-1"><StatusTag status={r.status} />{r.concept_id ? <Tag tone="info">Concept made</Tag> : null}</span></td>
                  <td className={TD}><SourceTag source={r.source} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty action={canWrite ? <Link href="/marketing/research?new=1#new" className={BUTTON_PRIMARY}>Save the first record</Link> : undefined}>
          {filtered ? 'No record matches this filter.' : 'Nothing has been saved yet. When you see a competitor advertisement or a market observation worth keeping, save it here with its source, then write what you make of it.'}
        </Empty>
      )}

      {imports.length ? (
        <Panel id="imports" title="Recent imports" note="Rolling an import back removes the records it added, including any that were edited since. Concepts already made from them are kept.">
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>File</th><th className={TH}>When</th><th className={TH}>Rows</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {imports.map((i) => (
                  <tr key={i.id}>
                    <td className={`${TD} break-all`}>{i.filename ?? 'Unnamed file'}</td>
                    <td className={`${TD} whitespace-nowrap`}>{fmtWhen(i.created_at)}</td>
                    <td className={`${TD} whitespace-nowrap tabular-nums`}>{i.rows_ok} imported of {i.rows_total}{i.rows_error ? `, ${i.rows_error} with errors` : ''}</td>
                    <td className={TD}><StatusTag status={i.status} /></td>
                    <td className={TD}>
                      {canWrite && i.status === 'done' ? (
                        <form action={rollbackResearchImport}><input type="hidden" name="import_id" value={i.id} /><button type="submit" className={BUTTON_DANGER}>Roll back</button></form>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}
    </div>
  )
}
