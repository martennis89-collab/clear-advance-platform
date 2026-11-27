import Link from 'next/link'
import type { ReactNode } from 'react'
import {
  BUTTON, BUTTON_PRIMARY, Caveat, Empty, EvidenceTag, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { lineMetrics } from '@/lib/marketing/funnel'
import { fmtCount, fmtMoney, fmtRate } from '@/lib/marketing/metrics'
import { getSettings, list } from '@/lib/marketing/service'
import { EXPERIMENT_CATEGORIES, type Angle, type Campaign, type Client, type ClientTreatment, type Concept, type Experiment, type ExperimentVariant, type Settings, type Treatment } from '@/lib/marketing/types'
import { UUID, staffOptions } from '../campaigns/plan'
import { createExperiment } from './actions'
import { DesignChoice } from './design-choice'
import { loadExperimentFigures, type FrozenEvaluation } from './figures'
import { CATEGORY_LABELS, DESIGNS, EXPERIMENT_STATUSES, METRIC_KEY, PRIMARY_METRICS, STATUS_LABELS, TEMPLATES, metricIsMoney, metricLabel } from './templates'

export const dynamic = 'force-dynamic'

type Db = Awaited<ReturnType<typeof requireMarketing>>['db']

/**
 * The Testing Lab: every structured question the agency is asking of its
 * advertising, by where it stands. A board, because the useful question on a
 * Monday is "what is running and what is waiting for a decision".
 */
export default async function TestingPage({ searchParams }: {
  searchParams: Promise<{ client?: string; category?: string; design?: string; new?: string; template?: string; concept?: string; compare?: string; a?: string; b?: string; error?: string; ok?: string }>
}) {
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  const today = new Date().toISOString().slice(0, 10)

  const clients = await list<Client>(db.from('mkt_clients').select('*').order('name'), 'clients')
  const chosen = clients.find((c) => c.code === q.client) ?? null
  const category = EXPERIMENT_CATEGORIES.find((c) => c === q.category)
  const design = DESIGNS.find(([key]) => key === q.design)?.[0]

  let query = db.from('mkt_experiments').select('*').order('updated_at', { ascending: false }).limit(500)
  if (chosen) query = query.eq('client_id', chosen.id)
  if (category) query = query.eq('category', category)
  if (design) query = query.eq('design', design)
  const experiments = await list<Experiment>(query, 'experiments')
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const filtered = Boolean(chosen || category || design)

  const needsReview = experiments.filter((e) => e.review_date && e.review_date <= today && ['planned', 'running', 'in_review'].includes(e.status))
  const inconclusive = experiments.filter((e) => e.status === 'completed' && (e.evidence_status === 'inconclusive' || e.evidence_status === 'insufficient_data' || e.evidence_status === 'needs_retesting'))
  const compareIds = (q.compare ? q.compare.split(',') : [q.a ?? '', q.b ?? '']).map((s) => s.trim()).filter((s) => UUID.test(s)).slice(0, 2)
  const newHref = `/marketing/testing?new=1${chosen ? `&client=${chosen.code}` : ''}`
  const filterQuery = [chosen && `client=${chosen.code}`, category && `category=${category}`, design && `design=${design}`].filter(Boolean).join('&')

  return (
    <>
      <PageHeader
        title="Testing lab"
        lead="Experiments are written down before they run: the hypothesis, the metric that decides, the date it will be judged. Afterwards a person records what the evidence supports."
        crumbs={[['Marketing OS', '/marketing']]}
        actions={<>{can('write') ? <Link href={newHref} className={BUTTON_PRIMARY}>New experiment</Link> : null}<a href={`/marketing/testing/export${filterQuery ? `?${filterQuery}` : ''}`} className={BUTTON}>Export CSV</a></>}
      />
      <Notice error={q.error} ok={q.ok} />

      {q.new === '1' && can('write') ? <NewExperiment db={db} clients={clients} chosen={chosen} templateKey={q.template} conceptId={q.concept} me={{ id: session.id, email: session.email }} today={today} /> : null}

      {compareIds.length === 2 ? <Compare db={db} ids={compareIds} clients={clients} today={today} back={`/marketing/testing${filterQuery ? `?${filterQuery}` : ''}`} /> : null}

      <form method="get" className="flex flex-wrap items-end gap-3">
        <Field label="Client">
          <select name="client" defaultValue={chosen?.code ?? ''} className={INPUT}>
            <option value="">All clients</option>
            {clients.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Category">
          <select name="category" defaultValue={category ?? ''} className={INPUT}>
            <option value="">All categories</option>
            {EXPERIMENT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
          </select>
        </Field>
        <Field label="Design">
          <select name="design" defaultValue={design ?? ''} className={INPUT}>
            <option value="">Both designs</option>
            {DESIGNS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </Field>
        <button type="submit" className={BUTTON}>Filter</button>
        {filtered ? <Link href="/marketing/testing" className={`${LINK} pb-2 text-sm`}>Clear</Link> : null}
      </form>

      {!experiments.length ? (
        <Empty action={can('write') ? <Link href={newHref} className={BUTTON_PRIMARY}>Write the first experiment</Link> : undefined}>
          {filtered
            ? 'No experiment matches these filters.'
            : 'No experiments yet. An experiment is one question about a concept, hook, offer or step of the funnel, with the metric and the date it will be judged on.'}
        </Empty>
      ) : (
        <>
          {needsReview.length ? (
            <Panel title="Needs review" note="The review date has passed and no evaluation is recorded.">
              <ul className="flex flex-col gap-1.5 text-sm">
                {needsReview.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Link href={`/marketing/testing/${e.id}#evaluation`} className={LINK}>{e.title}</Link>
                    <span className="text-xs text-[var(--color-muted)]">{clientOf.get(e.client_id)?.name} · review was due {fmtDate(e.review_date)}</span>
                    <StatusTag status={e.status} />
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          <section aria-label="Experiments by status" className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {EXPERIMENT_STATUSES.map((status) => {
              const column = experiments.filter((e) => e.status === status)
              return (
                <div key={status} className="flex min-w-0 flex-col gap-2 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-2">
                  <h2 className="flex items-center justify-between px-1 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">
                    <span>{STATUS_LABELS[status]}</span><span className="tabular-nums">{column.length}</span>
                  </h2>
                  {column.length ? (
                    <ul className="flex flex-col gap-2">
                      {column.map((e) => (
                        <li key={e.id} className="rounded border border-[var(--color-line)] bg-[var(--color-page)] p-2">
                          <Link href={`/marketing/testing/${e.id}`} className="block break-words text-sm font-medium hover:underline">{e.title}</Link>
                          <p className="mt-0.5 text-xs text-[var(--color-muted)]">{clientOf.get(e.client_id)?.name ?? 'Client'} · {CATEGORY_LABELS[e.category]}</p>
                          <p className="mt-1 flex flex-wrap gap-1">
                            <Tag tone={e.design === 'controlled' ? 'info' : 'quiet'}>{e.design === 'controlled' ? 'Controlled' : 'Observational'}</Tag>
                            {e.evidence_status ? <EvidenceTag status={e.evidence_status} /> : null}
                          </p>
                          <p className="mt-1 text-[11px] leading-4 text-[var(--color-muted)]">
                            {metricLabel(e.primary_metric)}
                            {e.review_date && status !== 'completed' && status !== 'cancelled' ? ` · review ${fmtDate(e.review_date)}` : ''}
                            {e.evaluated_at ? ` · evaluated ${fmtDate(e.evaluated_at)}` : ''}
                          </p>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="px-1 pb-1 text-xs text-[var(--color-muted)]">None.</p>
                  )}
                </div>
              )
            })}
          </section>

          {inconclusive.length ? (
            <Panel title="Inconclusive" note="Completed without an answer: insufficient data, inconclusive, or needs retesting. Each is a question still open.">
              <ul className="flex flex-col gap-1.5 text-sm">
                {inconclusive.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Link href={`/marketing/testing/${e.id}`} className={LINK}>{e.title}</Link>
                    <span className="text-xs text-[var(--color-muted)]">{clientOf.get(e.client_id)?.name}</span>
                    {e.evidence_status ? <EvidenceTag status={e.evidence_status} /> : null}
                    {e.next_action ? <span className="text-xs text-[var(--color-muted)]">Next: {e.next_action.slice(0, 120)}</span> : null}
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          {experiments.length >= 2 ? (
            <Panel title="Compare two experiments" note="Side by side: design, metric, figures, evidence and confounders.">
              <form method="get" className="flex flex-wrap items-end gap-3">
                {chosen ? <input type="hidden" name="client" value={chosen.code} /> : null}
                {category ? <input type="hidden" name="category" value={category} /> : null}
                {design ? <input type="hidden" name="design" value={design} /> : null}
                {(['a', 'b'] as const).map((name, i) => (
                  <Field key={name} label={i ? 'With' : 'Compare'}>
                    <select name={name} required defaultValue={compareIds[i] ?? ''} className={`${INPUT} max-w-72`}>
                      <option value="" disabled>Choose an experiment</option>
                      {experiments.map((e) => <option key={e.id} value={e.id}>{e.title.slice(0, 70)} ({STATUS_LABELS[e.status].toLowerCase()})</option>)}
                    </select>
                  </Field>
                ))}
                <button type="submit" className={BUTTON}>Compare</button>
              </form>
            </Panel>
          ) : null}
        </>
      )}
    </>
  )
}

async function NewExperiment({ db, clients, chosen, templateKey, conceptId, me, today }: { db: Db; clients: Client[]; chosen: Client | null; templateKey?: string; conceptId?: string; me: { id: string; email: string | null }; today: string }) {
  const usable = clients.filter((c) => c.status !== 'archived')
  const template = TEMPLATES.find((t) => t.key === templateKey)
  if (!usable.length) {
    return <Panel title="New experiment"><Empty action={<Link href="/marketing/clients" className={BUTTON}>Go to clients</Link>}>An experiment belongs to a client, and there is no client yet.</Empty></Panel>
  }
  if (!chosen || !template) {
    return (
      <Panel title="New experiment" note="Step 1 of 2: whose test is it, and what kind?">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="new" value="1" />
          {conceptId ? <input type="hidden" name="concept" value={conceptId} /> : null}
          <Field label="Client">
            <select name="client" required className={INPUT} defaultValue={chosen?.code ?? ''}>
              <option value="" disabled>Choose a client</option>
              {usable.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Template" hint="Fills in the category, a hypothesis to complete, the metric and a decision rule. All of it can be changed.">
            <select name="template" required className={INPUT} defaultValue={template?.key ?? 'concept'}>
              {TEMPLATES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </Field>
          <button type="submit" className={BUTTON_PRIMARY}>Continue</button>
          <Link href="/marketing/testing" className={`${LINK} pb-2 text-sm`}>Cancel</Link>
        </form>
      </Panel>
    )
  }

  const [cts, treatments, campaigns, people] = await Promise.all([
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', chosen.id).neq('status', 'archived').order('priority'), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
    list<Campaign>(db.from('mkt_campaigns').select('*').eq('client_id', chosen.id).neq('status', 'archived').order('created_at', { ascending: false }), 'campaigns'),
    staffOptions(db, me),
  ])
  const playbookIds = cts.map((c) => c.playbook_id).filter((x): x is string => Boolean(x))
  const [angles, concepts] = playbookIds.length
    ? await Promise.all([
        list<Angle>(db.from('mkt_angles').select('*').in('playbook_id', playbookIds).eq('archived', false).order('code').limit(1000), 'angles'),
        list<Concept>(db.from('mkt_concepts').select('*').in('playbook_id', playbookIds).eq('archived', false).order('code').limit(2000), 'concepts'),
      ])
    : [[], []]
  const usableConcepts = concepts.filter((c) => !c.client_id || c.client_id === chosen.id)
  const preset = usableConcepts.find((c) => c.id === conceptId)

  return (
    <Panel title={`New ${template.label.toLowerCase()} for ${chosen.name}`} actions={<Link href="/marketing/testing" className={`${LINK} text-sm`}>Cancel</Link>}>
      <form action={createExperiment} className="flex flex-col gap-4">
        <input type="hidden" name="client_id" value={chosen.id} />
        <div className={GRID2}>
          <Field label="Title" wide><input name="title" required maxLength={200} defaultValue={preset ? `${template.label}: ${preset.code} ${preset.title}` : ''} placeholder={`${template.label}: …`} className={INPUT} /></Field>
          <Field label="Category">
            <select name="category" defaultValue={template.category} className={INPUT}>
              {EXPERIMENT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
            </select>
          </Field>
          <Field label="Treatment">
            <select name="client_treatment_id" defaultValue={cts[0]?.id ?? ''} className={INPUT}>
              <option value="">No treatment</option>
              {cts.map((ct) => <option key={ct.id} value={ct.id}>{treatments.find((t) => t.id === ct.treatment_id)?.name ?? 'Treatment'}</option>)}
            </select>
          </Field>
          <Field label="Campaign">
            <select name="campaign_id" defaultValue="" className={INPUT}>
              <option value="">No campaign</option>
              {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Angle" hint="Left empty, the concept's own angle is used.">
            <select name="angle_id" defaultValue="" className={INPUT}>
              <option value="">From the concept</option>
              {angles.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.title}</option>)}
            </select>
          </Field>
          <Field label="Concept code" hint="Start typing a code or a title.">
            <input name="concept_code" list="new-experiment-concepts" defaultValue={preset?.code ?? ''} autoComplete="off" className={INPUT} />
            <datalist id="new-experiment-concepts">{usableConcepts.map((c) => <option key={c.id} value={c.code}>{c.title}</option>)}</datalist>
          </Field>
          <Field label="Owner">
            <select name="owner_id" defaultValue={me.id} className={INPUT}>
              <option value="">Nobody yet</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </Field>
        </div>

        <DesignChoice value={template.design === 'controlled' ? 'controlled' : 'observational'} />

        <div className={GRID2}>
          <Field label="Hypothesis" wide hint="If we … then … because … Complete each part; a hypothesis without a 'because' teaches nothing when it fails.">
            <textarea name="hypothesis" defaultValue={template.hypothesis} className={TEXTAREA} />
          </Field>
          <Field label="Objective" wide><input name="objective" className={INPUT} placeholder="What decision will this test inform?" /></Field>
          <Field label="Primary metric" hint="The one figure that decides. Chosen now, not after the results are in.">
            <select name="primary_metric" defaultValue={template.metric} className={INPUT}>
              {PRIMARY_METRICS.map(([key, label, of]) => <option key={key} value={key}>{label} ({of})</option>)}
            </select>
          </Field>
          <Field label="Secondary metrics" hint="One per line. Read for context; they do not decide."><textarea name="secondary_metrics" className={`${INPUT} min-h-14 leading-5`} /></Field>
          <Field label="Baseline" hint="What the metric is today, and over what period."><input name="baseline" className={INPUT} /></Field>
          <Field label={`Budget (${chosen.currency})`}><input name="budget" inputMode="decimal" className={INPUT} /></Field>
          <Field label="Start date"><input name="start_date" type="date" defaultValue={today} className={INPUT} /></Field>
          <Field label="Review date" hint="Required before the experiment can start."><input name="review_date" type="date" className={INPUT} /></Field>
          <Field label="Decision rule" wide><textarea name="decision_rule" defaultValue={template.rule} className={TEXTAREA} /></Field>
          <Field label="Known confounders" wide hint="Anything else that will change during the test: budget, offer, season, landing page, who answers the phone.">
            <textarea name="confounders" className={`${INPUT} min-h-14 leading-5`} />
          </Field>
        </div>
        <div><button type="submit" className={BUTTON_PRIMARY}>Create draft</button></div>
      </form>
    </Panel>
  )
}

async function side(db: Db, id: string, clients: Client[], settings: Settings, today: string) {
  const [experiment] = await list<Experiment>(db.from('mkt_experiments').select('*').eq('id', id), 'experiment')
  const client = experiment ? clients.find((c) => c.id === experiment.client_id) : undefined
  if (!experiment || !client) return null
  const variants = await list<ExperimentVariant>(db.from('mkt_experiment_variants').select('*').eq('experiment_id', id), 'variants')
  const frozen = experiment.status === 'completed' ? (experiment.evaluation as FrozenEvaluation | null) : null
  const live = frozen ? null : await loadExperimentFigures(db, experiment, client, variants, settings, today)
  const rows = frozen
    ? (frozen.variants ?? []).map((v) => ({ label: v.label, isControl: v.is_control, delivery: v.delivery, outcomes: v.outcomes }))
    : (live?.variants ?? []).map((v) => v.figures)
  return { experiment, client, rows, frozen: Boolean(frozen), window: frozen ? frozen.window ?? null : live ? { from: live.from, to: live.to } : null, assessment: frozen ? frozen.assessment ?? null : live?.assessment ?? null }
}

async function Compare({ db, ids, clients, today, back }: { db: Db; ids: string[]; clients: Client[]; today: string; back: string }) {
  const settings = await getSettings(db)
  const sides = (await Promise.all(ids.map((id) => side(db, id, clients, settings, today)))).filter((s): s is NonNullable<typeof s> => s !== null)
  if (sides.length < 2) return <Panel title="Comparison"><Empty action={<Link href={back} className={LINK}>Close</Link>}>One of those experiments no longer exists.</Empty></Panel>
  const anyObservational = sides.some((s) => s.experiment.design === 'observational')
  const sameMetric = sides[0].experiment.primary_metric === sides[1].experiment.primary_metric

  const metricOf = (s: (typeof sides)[number], row: (typeof sides)[number]['rows'][number]): string => {
    const key = s.experiment.primary_metric
    const value = lineMetrics(row.delivery, row.outcomes)[METRIC_KEY[key]] ?? null
    return METRIC_KEY[key] === undefined ? '—' : metricIsMoney(key) ? fmtMoney(value, s.client.currency) : fmtRate(value)
  }

  return (
    <Panel title="Comparison" actions={<Link href={back} className={`${LINK} text-sm`}>Close</Link>}>
      <div className="flex flex-col gap-3">
        <Caveat>
          Two experiments are two different situations: different weeks, budgets, audiences and often different clinics. Read this to understand each test, not to rank them.
          {anyObservational ? ' At least one is observational, so its figures describe what the platform chose to deliver and are not a measured effect.' : ''}
          {sameMetric ? '' : ' They were judged on different primary metrics.'}
        </Caveat>
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead>
              <tr><th className={TH}><span className="sr-only">Field</span></th>{sides.map((s) => <th key={s.experiment.id} className={TH}><Link href={`/marketing/testing/${s.experiment.id}`} className={`${LINK} normal-case`}>{s.experiment.title}</Link></th>)}</tr>
            </thead>
            <tbody>
              {([
                ['Client', (s) => s.client.name],
                ['Status', (s) => <StatusTag status={s.experiment.status} />],
                ['Category', (s) => CATEGORY_LABELS[s.experiment.category]],
                ['Design', (s) => (s.experiment.design === 'controlled' ? 'Controlled' : 'Observational (not an A/B test)')],
                ['Hypothesis', (s) => s.experiment.hypothesis],
                ['Primary metric', (s) => metricLabel(s.experiment.primary_metric)],
                ['Window', (s) => (s.window?.from ? `${fmtDate(s.window.from)} to ${fmtDate(s.window.to)}${s.frozen ? ' (frozen at evaluation)' : ' (to date)'}` : 'Not started')],
                ['Figures', (s) => s.rows.length ? (
                  <ul className="flex flex-col gap-1.5">
                    {s.rows.map((r) => (
                      <li key={r.label} className="tabular-nums">
                        <span className="font-medium">{r.label}</span>{r.isControl ? ' (control)' : ''}: {fmtMoney(r.delivery.spend, s.client.currency)} · {fmtCount(r.delivery.impressions)} impr.
                        {r.outcomes ? ` · ${r.outcomes.leads} enquiries · ${r.outcomes.qualified} qualified · ${r.outcomes.booked} booked · ${r.outcomes.attended} attended · ${r.outcomes.won} accepted` : ' · no CRM outcomes'}
                        <br /><span className="text-xs text-[var(--color-muted)]">{metricLabel(s.experiment.primary_metric)}: {metricOf(s, r)}</span>
                      </li>
                    ))}
                  </ul>
                ) : 'No variants'],
                ['Evidence', (s) => s.experiment.evidence_status
                  ? <span className="flex flex-wrap items-center gap-1"><EvidenceTag status={s.experiment.evidence_status} /> recorded by a person, confidence {s.experiment.confidence ?? '—'}</span>
                  : s.assessment ? <span className="flex flex-wrap items-center gap-1"><EvidenceTag status={s.assessment.suggested} /> suggested, not yet evaluated</span> : 'Not started'],
                ['Limitations', (s) => s.assessment?.limitations.length ? <ul className="list-disc pl-4">{s.assessment.limitations.map((l) => <li key={l}>{l}</li>)}</ul> : '—'],
                ['Known confounders', (s) => s.experiment.confounders],
                ['Decision', (s) => s.experiment.decision],
                ['Learning', (s) => s.experiment.learning],
              ] as [string, (s: (typeof sides)[number]) => ReactNode][]).map(([label, cell]) => (
                <tr key={label}>
                  <th scope="row" className={`${TD} whitespace-nowrap text-left text-xs font-medium text-[var(--color-muted)]`}>{label}</th>
                  {sides.map((s) => <td key={s.experiment.id} className={`${TD} min-w-56 whitespace-pre-wrap break-words`}>{cell(s) || '—'}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Panel>
  )
}
