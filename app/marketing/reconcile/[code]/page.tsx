import Link from 'next/link'
import type { ReactNode } from 'react'
import {
  BUTTON, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Empty, Field, INPUT, LINK, Notice, PageHeader, Panel, SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate, fmtWhen,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { aiFromEnv } from '@/lib/marketing/ai/provider'
import {
  DELIVERY, HISTORY_SOURCES, PUBLICATION, decodeAiSuggestions, loadReconciliation, statusUnknown, suggestFor, unclassified, type AdRow, type Index, type Suggestion,
} from '@/lib/marketing/reconcile'
import { EVIDENCE_LABELS } from '@/lib/marketing/types'
import { findClient } from '../../clients/load'
import { recordHistoryAction, saveAdsAction, saveAssetsAction, suggestWithAiAction } from '../actions'

export const dynamic = 'force-dynamic'

const PER_PAGE = 40
const VIEWS: [string, string][] = [['unclassified', 'Lacking a concept, angle or hook'], ['no_asset', 'Without a creative'], ['all', 'All ads']]
const SMALL_SELECT = `${INPUT} min-w-36 py-1 text-xs`

type Query = { view?: string; suggest?: string; ai?: string; page?: string; error?: string; ok?: string }

/**
 * One client's historical reconciliation: a checklist with live counts, and
 * the work itself under each step. Unknown stays unknown until a person says
 * otherwise; suggestions are starting values in a select, shown with the
 * reason, and saved only for the rows a person ticks.
 */
export default async function ReconcileClient({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Query> }) {
  const [{ code }, q] = await Promise.all([params, searchParams])
  const { db, can } = await requireMarketing()
  const client = await findClient(db, code)
  const r = await loadReconciliation(db, client)
  const writable = can('write')
  const base = `/marketing/reconcile/${client.code}`
  const provider = aiFromEnv()
  const ai = provider !== null
  // The test adapter answers by rule. Its suggestions say so, wherever they are shown.
  const aiFixture = provider?.name === 'fixture'

  const view = VIEWS.some(([k]) => k === q.view) ? q.view! : 'unclassified'
  const campaignName = new Map(r.campaigns.map((c) => [c.id, c.name]))
  const filtered = r.ads.filter((a) => (view === 'unclassified' ? unclassified(a) : view === 'no_asset' ? !a.asset_id : true))
  const pages = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const page = Math.min(pages, Math.max(1, Number(q.page) || 1))
  const shown = filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE)

  // Suggestions are computed for the rows on screen, never stored. "rules" reads names; "ai" reads what the model said, carried in the URL.
  const suggestions = new Map<string, Suggestion>()
  const noSuggestion = new Map<string, string>()
  if (q.suggest === 'rules') {
    for (const ad of shown.filter((a) => !a.concept_id)) {
      const s = suggestFor(ad, campaignName.get(ad.campaign_id) ?? null, r.index)
      if (s.suggestion) suggestions.set(ad.id, s.suggestion)
      else noSuggestion.set(ad.id, s.why)
    }
  } else if (q.suggest === 'ai') {
    for (const s of decodeAiSuggestions(q.ai, r.ads.map((a) => a.id))) {
      const concept = r.index.concepts.find((c) => c.code === s.conceptCode)
      if (concept) suggestions.set(s.adId, { conceptId: concept.id, angleId: concept.angleIds[0] ?? null, hookId: null, via: 'ai', score: 0, reason: s.reason })
    }
  }

  const unknown = r.ads.filter(statusUnknown)
  const looseAssets = r.assets.filter((a) => !a.concept_id)
  const historical = r.experiments.filter((e) => (e.evaluation as Record<string, unknown> | null)?.historical === true)
  const p = r.progress
  const here = (extra: Record<string, string | null>) => {
    const u = new URLSearchParams()
    const merged = { view, suggest: q.suggest ?? null, ai: q.ai ?? null, page: page > 1 ? String(page) : null, ...extra }
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v)
    const s = u.toString()
    return `${base}${s ? `?${s}` : ''}`
  }
  const back = here({})

  const steps: { n: number; title: string; anchor: string; count: number | null; done: boolean; note: ReactNode }[] = [
    { n: 1, title: 'Bring in campaigns and performance', anchor: 'import', count: r.imports.filter((i) => i.status !== 'rolled_back').length, done: r.ads.length > 0, note: `${r.campaigns.length} campaigns, ${r.ads.length} ads on file` },
    { n: 2, title: 'Bring in creatives', anchor: 'bring-creatives', count: r.assets.length, done: r.assets.length > 0, note: `${r.assets.length} creatives on file` },
    { n: 3, title: 'Classify advertisements', anchor: 'classify', count: r.ads.filter(unclassified).length, done: r.ads.length > 0 && !r.ads.some((a) => !a.concept_id), note: `${r.ads.filter((a) => !a.concept_id).length} without a concept; ${r.ads.filter(unclassified).length} lacking a concept, angle or hook` },
    { n: 4, title: 'Classify creatives', anchor: 'creatives', count: looseAssets.length, done: looseAssets.length === 0, note: `${looseAssets.length} without a concept` },
    { n: 5, title: 'Confirm status', anchor: 'status', count: unknown.length, done: unknown.length === 0, note: `${unknown.length} ads whose publication or delivery is unknown` },
    { n: 6, title: 'Record historical experiments and known outcomes', anchor: 'history', count: historical.length, done: false, note: `${historical.length} recorded` },
    { n: 7, title: 'What is still missing', anchor: 'missing', count: r.missing.length, done: r.missing.length === 0, note: r.missing.length ? `${r.missing.length} open items` : 'nothing listed' },
  ]

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`Reconciliation: ${client.name}`}
        lead="Bring in what this client already ran, attach it to the library, and see what is still unknown. Unknown records stay unknown until a person verifies them; nothing is defaulted and nothing is classified without someone confirming it."
        crumbs={[['Marketing OS', '/marketing'], ['Reconciliation', '/marketing/reconcile'], [client.name, `/marketing/clients/${client.code}`]]}
        actions={<Link href={`/marketing/clients/${client.code}`} className={BUTTON_SMALL}>Client workspace</Link>}
      />
      <Notice error={q.error} ok={q.ok} />

      <Panel title="Progress" note="The share of this client's ads that are classified (have a concept) and whose publication and delivery status is known.">
        {p.total ? (
          <div className="flex flex-col gap-2 text-sm">
            <p><span className="text-lg font-medium tabular-nums">{Math.round((p.share ?? 0) * 100)}%</span> <span className="text-[var(--color-muted)]">— {p.done} of {p.total} ads classified with a known status ({p.classified} classified, {p.confirmed} with a known status)</span></p>
            <div className="h-2 w-full overflow-hidden rounded bg-[var(--color-page)]" role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-label="Ads reconciled">
              <div className="h-full bg-[var(--color-accent)]" style={{ width: `${Math.round((p.share ?? 0) * 100)}%` }} />
            </div>
          </div>
        ) : <p className="text-sm text-[var(--color-muted)]">No ads on file yet, so there is nothing to measure. Start with step 1.</p>}
      </Panel>

      <Panel title="Checklist">
        <ol className="flex flex-col divide-y divide-[var(--color-line)] text-sm">
          {steps.map((s) => (
            <li key={s.n} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
              <span className="w-5 shrink-0 tabular-nums text-[var(--color-muted)]">{s.n}.</span>
              <a href={`#${s.anchor}`} className={`${LINK} font-medium`}>{s.title}</a>
              {s.done ? <Tag tone="good">Done</Tag> : s.n === 6 ? <Tag>{s.count} recorded</Tag> : s.count ? <Tag tone="wait">{s.count} to do</Tag> : <Tag>Not started</Tag>}
              <span className="text-xs text-[var(--color-muted)]">{s.note}</span>
            </li>
          ))}
        </ol>
      </Panel>

      <Panel id="import" title="1. Bring in campaigns and performance" note="Imported campaigns and ads arrive with their publication and delivery status unknown. That is the truth about them until someone checks.">
        <div className="flex flex-col gap-3 text-sm">
          <p className="flex flex-wrap gap-2">
            <Link href={`/marketing/campaigns/import?client=${client.code}`} className={BUTTON_PRIMARY}>Import performance (CSV or XLSX)</Link>
            <Link href={`/marketing/import/campaigns?client=${client.code}`} className={BUTTON}>Import campaigns</Link>
            <Link href={`/marketing/import/ads?client=${client.code}`} className={BUTTON}>Import ads</Link>
            <Link href="/marketing/import" className={BUTTON}>All imports</Link>
            <Link href="/marketing/integrations" className={BUTTON}>Meta sync on Integrations</Link>
          </p>
          {r.imports.length ? (
            <div className={TABLE_WRAP}><table className={TABLE}>
              <thead><tr><th className={TH}>Imported</th><th className={TH}>Kind</th><th className={TH}>File</th><th className={`${TH} text-right`}>Rows</th><th className={TH}>Status</th></tr></thead>
              <tbody>{r.imports.map((i) => (
                <tr key={i.id}>
                  <td className={`${TD} whitespace-nowrap`}>{fmtWhen(i.created_at)}</td>
                  <td className={TD}>{i.kind}</td>
                  <td className={`${TD} break-all`}>{i.filename ?? '—'}</td>
                  <td className={`${TD} text-right tabular-nums`}>{i.rows_ok}{i.rows_error ? <span className="text-amber-800"> · {i.rows_error} with errors</span> : null}</td>
                  <td className={TD}><StatusTag status={i.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <p className="text-[var(--color-muted)]">Nothing has been imported for this client yet.</p>}
          {r.syncs.length ? (
            <p className="text-xs text-[var(--color-muted)]">Connector runs for this client: {r.syncs.map((s) => `${s.provider.replaceAll('_', ' ')} ${s.status}${s.mode === 'fixture' ? ' (test fixture, not live)' : ''} ${fmtWhen(s.started_at)}`).join(' · ')}</p>
          ) : null}
        </div>
      </Panel>

      <Panel id="bring-creatives" title="2. Bring in creatives" note="Upload the files the client already ran, or import a list of creatives with their metadata.">
        <div className="flex flex-col gap-2 text-sm">
          <p className="flex flex-wrap gap-2">
            <Link href={`/marketing/library?client=${client.code}`} className={BUTTON_PRIMARY}>Upload in the creative library</Link>
            <Link href={`/marketing/import/creatives?client=${client.code}`} className={BUTTON}>Import creative metadata</Link>
          </p>
          <p className="text-[var(--color-muted)]">{r.assets.length} creatives on file for {client.name}; {looseAssets.length} of them have no concept yet (step 4).</p>
        </div>
      </Panel>

      <Panel
        id="classify" title="3. Classify advertisements"
        note="Tick the rows you have checked, then save. A row that is not ticked is not saved, whatever its selects say."
        actions={
          <span className="flex flex-wrap items-center gap-2">
            <Link href={`${here({ suggest: 'rules', ai: null, view: 'unclassified', page: null })}#classify`} className={BUTTON_SMALL}>Suggest from names</Link>
            {ai && writable ? (
              <form action={suggestWithAiAction}><input type="hidden" name="code" value={client.code} /><input type="hidden" name="back" value={base} /><button type="submit" className={BUTTON_SMALL}>Suggest with AI</button></form>
            ) : null}
            {q.suggest ? <Link href={`${here({ suggest: null, ai: null })}#classify`} className={BUTTON_SMALL}>Clear suggestions</Link> : null}
          </span>
        }
      >
        <div className="flex flex-col gap-3">
          {!ai ? <p className="text-xs text-[var(--color-muted)]">AI is not connected, so &ldquo;Suggest with AI&rdquo; is not offered. Rule-based suggestions are available: they read the naming convention and the words an ad name shares with a concept&apos;s title.</p> : <p className="text-xs text-[var(--color-muted)]">&ldquo;Suggest with AI&rdquo; sends only ad names, campaign names and the list of concept codes and titles. No figures and no patient data. Its use is recorded.{aiFixture ? ' Connected to the test adapter, not a real model: its suggestions are made by rule, for testing the screen.' : ''}</p>}
          {q.suggest ? <Caveat>Suggestions are pre-filled in the selects and marked with why they were made. They are not saved. Check each one, tick the rows that are right, and save.</Caveat> : null}
          <nav aria-label="Which ads" className="flex flex-wrap gap-2 text-xs">
            {VIEWS.map(([k, label]) => <Link key={k} href={`${here({ view: k, page: null })}#classify`} aria-current={k === view ? 'page' : undefined} className={`${LINK} ${k === view ? 'font-medium text-[var(--color-ink)]' : 'text-[var(--color-muted)]'}`}>{label} ({r.ads.filter((a) => (k === 'unclassified' ? unclassified(a) : k === 'no_asset' ? !a.asset_id : true)).length})</Link>)}
          </nav>

          {!r.index.concepts.length ? (
            <Empty action={<Link href={`/marketing/clients/${client.code}?tab=treatments`} className={LINK}>Assign a treatment</Link>}>This client has no treatment with a playbook, so there are no concepts to classify against.</Empty>
          ) : !shown.length ? (
            <Empty action={view !== 'all' ? <Link href={`${here({ view: 'all', page: null })}#classify`} className={LINK}>Show all ads</Link> : <Link href={`/marketing/campaigns/import?client=${client.code}`} className={LINK}>Import ads</Link>}>
              {view === 'all' ? 'No ads on file for this client yet.' : 'No ad in this list. Everything here is classified.'}
            </Empty>
          ) : (
            <form action={saveAdsAction} className="flex flex-col gap-3">
              <input type="hidden" name="code" value={client.code} />
              <input type="hidden" name="back" value={back} />
              <input type="hidden" name="anchor" value="classify" />
              {writable ? <BulkBar index={r.index} assets={r.assets} /> : null}
              <div className={TABLE_WRAP}>
                <table className={TABLE}>
                  <thead><tr>
                    <th className={TH}><span className="sr-only">Tick to save</span></th><th className={TH}>Ad</th><th className={TH}>Treatment</th><th className={TH}>Concept</th><th className={TH}>Angle</th><th className={TH}>Hook</th><th className={TH}>Creative</th><th className={TH}>Publication</th><th className={TH}>Delivery</th><th className={TH}>Verified</th>
                  </tr></thead>
                  <tbody>
                    {shown.map((ad) => <AdRowView key={ad.id} ad={ad} index={r.index} assets={r.assets} campaign={campaignName.get(ad.campaign_id) ?? ''} suggestion={suggestions.get(ad.id)} why={noSuggestion.get(ad.id)} writable={writable} aiFixture={aiFixture} />)}
                  </tbody>
                </table>
              </div>
              {pages > 1 ? (
                <p className="flex flex-wrap gap-3 text-xs">
                  Page {page} of {pages}.
                  {page > 1 ? <Link href={`${here({ page: String(page - 1) })}#classify`} className={LINK}>Previous</Link> : null}
                  {page < pages ? <Link href={`${here({ page: String(page + 1) })}#classify`} className={LINK}>Next</Link> : null}
                  <span className="text-[var(--color-muted)]">Ticked rows are saved from this page only.</span>
                </p>
              ) : null}
              {writable ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="submit" name="mode" value="rows" className={BUTTON_PRIMARY}>Save ticked rows as set</button>
                  <span className="text-xs text-[var(--color-muted)]">Choosing a concept without an angle gives the ad that concept&apos;s home angle. Changing or verifying a status stamps your name and the time.</span>
                </div>
              ) : <p className="text-xs text-[var(--color-muted)]">Your role can read this page but not change it.</p>}
            </form>
          )}
        </div>
      </Panel>

      <Panel id="creatives" title="4. Classify creatives" note="Creatives with no concept. The angle is the concept's home angle and the treatment its playbook's.">
        {looseAssets.length ? (
          <form action={saveAssetsAction} className="flex flex-col gap-3">
            <input type="hidden" name="code" value={client.code} />
            <input type="hidden" name="back" value={back} />
            <Caveat>Giving an approved creative a concept changes what was approved, so it returns to draft and has to be approved again.</Caveat>
            {writable ? (
              <div className="flex flex-wrap items-end gap-2 rounded border border-dashed border-[var(--color-line)] p-3">
                <Field label="Concept for every ticked creative"><ConceptSelect name="bulk_asset_concept" index={r.index} value="" /></Field>
                <button type="submit" name="mode" value="bulk" className={BUTTON}>Apply to ticked creatives</button>
              </div>
            ) : null}
            <div className={TABLE_WRAP}><table className={TABLE}>
              <thead><tr><th className={TH}><span className="sr-only">Tick to save</span></th><th className={TH}>Creative</th><th className={TH}>Kind</th><th className={TH}>Source</th><th className={TH}>Status</th><th className={TH}>Concept</th></tr></thead>
              <tbody>{looseAssets.slice(0, 100).map((a) => (
                <tr key={a.id}>
                  <td className={TD}>{writable ? <input type="checkbox" name="sel_asset" value={a.id} aria-label={`Save ${a.title}`} /> : null}</td>
                  <td className={TD}><Link href={`/marketing/library/${a.id}`} className={LINK}>{a.title}</Link>{a.code ? <div className="mt-0.5"><span className={CODE}>{a.code}</span></div> : null}<div className="text-xs text-[var(--color-muted)]">{fmtDate(a.created_at)}</div></td>
                  <td className={TD}>{a.kind}</td>
                  <td className={TD}>{a.source.replaceAll('_', ' ')}</td>
                  <td className={TD}><StatusTag status={a.status} /></td>
                  <td className={TD}><ConceptSelect name={`asset_concept_${a.id}`} index={r.index} value="" disabled={!writable} /></td>
                </tr>
              ))}</tbody>
            </table></div>
            {looseAssets.length > 100 ? <p className="text-xs text-[var(--color-muted)]">Showing the newest 100 of {looseAssets.length}. Save these and the rest move up.</p> : null}
            {writable ? <div><button type="submit" name="mode" value="rows" className={BUTTON_PRIMARY}>Save ticked creatives as set</button></div> : null}
          </form>
        ) : <p className="text-sm text-[var(--color-muted)]">Every creative on file for this client has a concept.</p>}
      </Panel>

      <Panel id="status" title="5. Confirm status" note="Ads whose publication or delivery is unknown. Confirm what you have checked in Ads Manager; anything you have not checked stays unknown.">
        {unknown.length ? (
          <form action={saveAdsAction} className="flex flex-col gap-3">
            <input type="hidden" name="code" value={client.code} />
            <input type="hidden" name="back" value={back} />
            <input type="hidden" name="anchor" value="status" />
            {writable ? (
              <div className="flex flex-wrap items-end gap-2 rounded border border-dashed border-[var(--color-line)] p-3">
                <Field label="Publication"><StatusSelect name="bulk_pub" options={PUBLICATION} value="" blank="Leave as is" /></Field>
                <Field label="Delivery"><StatusSelect name="bulk_del" options={DELIVERY} value="" blank="Leave as is" /></Field>
                <label className="flex items-center gap-2 pb-1.5 text-sm"><input type="checkbox" name="bulk_verified" value="1" /> Verified</label>
                <button type="submit" name="mode" value="bulk" className={BUTTON}>Apply to ticked ads</button>
              </div>
            ) : null}
            <div className={TABLE_WRAP}><table className={TABLE}>
              <thead><tr><th className={TH}><span className="sr-only">Tick to save</span></th><th className={TH}>Ad</th><th className={TH}>Campaign</th><th className={TH}>Source</th><th className={TH}>Publication</th><th className={TH}>Delivery</th><th className={TH}>Verified</th></tr></thead>
              <tbody>{unknown.slice(0, 100).map((ad) => (
                <tr key={ad.id}>
                  <td className={TD}>{writable ? <input type="checkbox" name="sel" value={ad.id} aria-label={`Save ${ad.name}`} /> : null}</td>
                  <td className={`${TD} break-all`}><Link href={`/marketing/campaigns/${ad.campaign_id}#ad-${ad.id}`} className={LINK}>{ad.name}</Link></td>
                  <td className={`${TD} break-words`}>{campaignName.get(ad.campaign_id) ?? '—'}</td>
                  <td className={TD}><SourceTag source={ad.status_source} /></td>
                  <td className={TD}><StatusSelect name={`pub_${ad.id}`} options={PUBLICATION} value={ad.publication_status} disabled={!writable} /></td>
                  <td className={TD}><StatusSelect name={`del_${ad.id}`} options={DELIVERY} value={ad.delivery_status} disabled={!writable} /></td>
                  <td className={TD}><input type="checkbox" name={`verified_${ad.id}`} value="1" disabled={!writable} aria-label={`${ad.name} verified`} /></td>
                </tr>
              ))}</tbody>
            </table></div>
            {unknown.length > 100 ? <p className="text-xs text-[var(--color-muted)]">Showing 100 of {unknown.length}.</p> : null}
            {writable ? <div><button type="submit" name="mode" value="rows" className={BUTTON_PRIMARY}>Save ticked ads as set</button></div> : null}
          </form>
        ) : <p className="text-sm text-[var(--color-muted)]">Every ad on file has a known publication and delivery status.</p>}
      </Panel>

      <Panel id="history" title="6. Record historical experiments and known outcomes" note="A test that ran before this workspace existed. It is recorded as a completed, observational experiment, flagged historical, with where the knowledge comes from.">
        <div className="flex flex-col gap-4">
          <Caveat>Unknown stays unknown. Record only what someone actually knows, say where it comes from, and leave the confidence low unless there are figures behind it. Nothing is to be guessed or filled in to complete the record.</Caveat>
          {writable && r.index.concepts.length ? (
            <form action={recordHistoryAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input type="hidden" name="code" value={client.code} />
              <input type="hidden" name="back" value={back} />
              <Field label="Title"><input name="title" required maxLength={200} className={INPUT} placeholder="Meeting concept, spring 2025" /></Field>
              <Field label="Concept tested"><ConceptSelect name="concept_id" index={r.index} value="" required /></Field>
              <Field label="From"><input name="from" type="date" className={INPUT} /></Field>
              <Field label="To" hint="The evidence is dated to this day, so an old result ages like any other."><input name="to" type="date" className={INPUT} /></Field>
              <Field label="What was observed" wide><textarea name="observed" required className={TEXTAREA} placeholder="What happened, in the words of whoever knows it, with any figures and where they are kept." /></Field>
              <Field label="Evidence status">
                <select name="evidence_status" required defaultValue="" className={INPUT}>
                  <option value="" disabled>Choose</option>
                  {(['insufficient_data', 'inconclusive', 'promising', 'validated', 'unsuccessful'] as const).map((k) => <option key={k} value={k}>{EVIDENCE_LABELS[k]}</option>)}
                </select>
              </Field>
              <Field label="Confidence">
                <select name="confidence" defaultValue="low" className={INPUT}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>
              </Field>
              <Field label="Source of this knowledge" hint="Required.">
                <select name="source" required defaultValue="" className={INPUT}>
                  <option value="" disabled>Choose</option>
                  {HISTORY_SOURCES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </Field>
              <div className="flex items-end"><button type="submit" className={BUTTON_PRIMARY}>Record historical experiment</button></div>
            </form>
          ) : !r.index.concepts.length ? <p className="text-sm text-[var(--color-muted)]">Assign a treatment first: a test is recorded against a concept.</p> : null}
          {historical.length ? (
            <ul className="flex flex-col gap-1 text-sm">
              {historical.map((e) => {
                const ev = e.evaluation as Record<string, string | null>
                return (
                  <li key={e.id} className="flex flex-wrap items-baseline gap-2">
                    <Link href={`/marketing/testing/${e.id}`} className={LINK}>{e.title}</Link>
                    {e.evidence_status ? <Tag>{EVIDENCE_LABELS[e.evidence_status]}</Tag> : null}
                    <span className="text-xs text-[var(--color-muted)]">historical · from {HISTORY_SOURCES.find(([k]) => k === ev.source)?.[1].toLowerCase() ?? ev.source} · {ev.observed_from ? fmtDate(ev.observed_from) : '?'} to {ev.observed_to ? fmtDate(ev.observed_to) : '?'}</span>
                  </li>
                )
              })}
            </ul>
          ) : null}
        </div>
      </Panel>

      <Panel id="missing" title="7. What is still missing" note="Generated from the records as they are now. Each line opens the place to fix it.">
        {r.missing.length ? (
          <ul className="flex flex-col divide-y divide-[var(--color-line)] text-sm">
            {r.missing.map((m) => (
              <li key={m.key} className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
                <Link href={m.href} className={LINK}>{m.label}</Link>
                <span className="tabular-nums text-[var(--color-muted)]">{m.key === 'no_crm' ? '' : m.count}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-[var(--color-muted)]">Nothing is listed as missing. New imports add to this list again.</p>}
        {r.unattributed === null && client.organization_id ? <p className="mt-2 text-xs text-[var(--color-muted)]">Unattributed enquiries could not be counted from the CRM just now.</p> : null}
      </Panel>
    </div>
  )
}

function ConceptSelect({ name, index, value, disabled, required }: { name: string; index: Index; value: string; disabled?: boolean; required?: boolean }) {
  const treatments = [...new Set(index.concepts.map((c) => c.treatmentCode))]
  return (
    <select name={name} defaultValue={value} disabled={disabled} required={required} className={SMALL_SELECT} aria-label="Concept">
      <option value="">{required ? 'Choose' : '—'}</option>
      {treatments.map((t) => (
        <optgroup key={t} label={t}>
          {index.concepts.filter((c) => c.treatmentCode === t).map((c) => <option key={c.id} value={c.id}>{c.code} — {c.title}{c.client_id ? ' (own)' : ''}</option>)}
        </optgroup>
      ))}
    </select>
  )
}

function StatusSelect({ name, options, value, disabled, blank }: { name: string; options: [string, string][]; value: string; disabled?: boolean; blank?: string }) {
  return (
    <select name={name} defaultValue={value} disabled={disabled} className={SMALL_SELECT}>
      {blank ? <option value="">{blank}</option> : null}
      {options.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
    </select>
  )
}

function BulkBar({ index, assets }: { index: Index; assets: { id: string; title: string; code: string | null; status: string }[] }) {
  return (
    <details className="rounded border border-dashed border-[var(--color-line)] px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">Apply one value to every ticked row</summary>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <Field label="Concept"><ConceptSelect name="bulk_concept" index={index} value="" /></Field>
        <Field label="Angle">
          <select name="bulk_angle" defaultValue="" className={SMALL_SELECT}><option value="">Leave as is</option>{index.angles.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.title}</option>)}</select>
        </Field>
        <Field label="Hook">
          <select name="bulk_hook" defaultValue="" className={SMALL_SELECT}>
            <option value="">Leave as is</option>
            {index.concepts.filter((c) => index.hooks.some((h) => h.concept_id === c.id)).map((c) => (
              <optgroup key={c.id} label={c.code}>{index.hooks.filter((h) => h.concept_id === c.id).map((h) => <option key={h.id} value={h.id}>{h.short_code} {h.text.slice(0, 50)}</option>)}</optgroup>
            ))}
          </select>
        </Field>
        <Field label="Creative">
          <select name="bulk_asset" defaultValue="" className={SMALL_SELECT}><option value="">Leave as is</option>{assets.map((a) => <option key={a.id} value={a.id}>{a.code ?? a.title} ({a.status.replaceAll('_', ' ')})</option>)}</select>
        </Field>
        <Field label="Publication"><StatusSelect name="bulk_pub" options={PUBLICATION} value="" blank="Leave as is" /></Field>
        <Field label="Delivery"><StatusSelect name="bulk_del" options={DELIVERY} value="" blank="Leave as is" /></Field>
        <label className="flex items-center gap-2 pb-1.5 text-sm"><input type="checkbox" name="bulk_verified" value="1" /> Verified</label>
        <button type="submit" name="mode" value="bulk" className={BUTTON}>Apply to ticked rows</button>
      </div>
      <p className="mt-1 text-[11px] leading-4 text-[var(--color-muted)]">A hook must belong to the concept; a creative already on a published ad must be approved. Rows that break a rule are refused by name and nothing after them is saved.</p>
    </details>
  )
}

function AdRowView({ ad, index, assets, campaign, suggestion, why, writable, aiFixture }: {
  ad: AdRow; index: Index; assets: { id: string; title: string; code: string | null; status: string }[]; campaign: string; suggestion?: Suggestion; why?: string; writable: boolean; aiFixture: boolean
}) {
  const conceptId = suggestion?.conceptId ?? ad.concept_id ?? ''
  const concept = index.concepts.find((c) => c.id === conceptId)
  const angleId = suggestion?.angleId ?? ad.angle_id ?? ''
  const hookId = suggestion?.hookId ?? ad.hook_id ?? ''
  const current = index.concepts.find((c) => c.id === ad.concept_id)
  const hooks = concept ? index.hooks.filter((h) => h.concept_id === concept.id) : []
  return (
    <tr className={suggestion ? 'bg-amber-50/50' : undefined}>
      <td className={TD}>{writable ? <input type="checkbox" name="sel" value={ad.id} aria-label={`Save ${ad.name}`} /> : null}</td>
      <td className={`${TD} min-w-52`}>
        <Link href={`/marketing/campaigns/${ad.campaign_id}#ad-${ad.id}`} className={`${LINK} break-all`}>{ad.name}</Link>
        <span className="block text-xs text-[var(--color-muted)]">{campaign}{ad.external_id ? ` · Meta id ${ad.external_id}` : ''}</span>
        <span className="block text-xs">{current ? <span className={CODE}>{current.code}</span> : <span className="text-amber-800">No concept</span>}</span>
        {suggestion ? (
          <span className="mt-1 block text-xs text-amber-900">
            <Tag tone="wait">{suggestion.via === 'ai' ? (aiFixture ? 'Test adapter suggestion - not a real model' : 'AI suggestion') : suggestion.via === 'naming' ? 'Suggested: naming convention' : 'Suggested: shared words'}</Tag> {suggestion.reason} Not saved until ticked.
          </span>
        ) : why ? <span className="mt-1 block text-xs text-[var(--color-muted)]">No suggestion: {why}</span> : null}
      </td>
      <td className={TD}>
        <select name={`treatment_${ad.id}`} defaultValue={concept?.treatmentId ?? ''} disabled={!writable} className={SMALL_SELECT} aria-label="Treatment">
          <option value="">—</option>
          {[...new Map(index.concepts.map((c) => [c.treatmentId, c.treatmentCode])).entries()].map(([id, code]) => <option key={id} value={id}>{code}</option>)}
        </select>
      </td>
      <td className={TD}><ConceptSelect name={`concept_${ad.id}`} index={index} value={conceptId} disabled={!writable} /></td>
      <td className={TD}>
        <select name={`angle_${ad.id}`} defaultValue={angleId} disabled={!writable} className={SMALL_SELECT} aria-label="Angle">
          <option value="">{concept ? 'Home angle' : '—'}</option>
          {(concept ? index.angles.filter((a) => concept.angleIds.includes(a.id)) : index.angles).map((a) => <option key={a.id} value={a.id}>{a.code} — {a.title}</option>)}
        </select>
      </td>
      <td className={TD}>
        {hooks.length ? (
          <select name={`hook_${ad.id}`} defaultValue={hookId} disabled={!writable} className={SMALL_SELECT} aria-label="Hook">
            <option value="">—</option>
            {hooks.map((h) => <option key={h.id} value={h.id}>{h.short_code} {h.text.slice(0, 40)}</option>)}
          </select>
        ) : <span className="text-xs text-[var(--color-muted)]">{concept ? 'No hooks' : 'Choose a concept and save; its hooks then appear here'}</span>}
      </td>
      <td className={TD}>
        <select name={`asset_${ad.id}`} defaultValue={ad.asset_id ?? ''} disabled={!writable} className={SMALL_SELECT} aria-label="Creative">
          <option value="">—</option>
          {assets.map((a) => <option key={a.id} value={a.id}>{a.code ?? a.title} ({a.status.replaceAll('_', ' ')})</option>)}
        </select>
      </td>
      <td className={TD}><StatusSelect name={`pub_${ad.id}`} options={PUBLICATION} value={ad.publication_status} disabled={!writable} /></td>
      <td className={TD}><StatusSelect name={`del_${ad.id}`} options={DELIVERY} value={ad.delivery_status} disabled={!writable} /></td>
      <td className={TD}><input type="checkbox" name={`verified_${ad.id}`} value="1" disabled={!writable} aria-label={`${ad.name} verified`} /></td>
    </tr>
  )
}
