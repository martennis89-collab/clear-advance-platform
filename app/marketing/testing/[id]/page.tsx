import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, Caveat, Empty, EvidenceTag, Fact, Field, GRID2, GRID4, INPUT, LINK, Notice, PageHeader, Panel, SourceTag, StatusTag,
  TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate, fmtWhen,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { hrefFor } from '@/lib/marketing/links'
import { lineMetrics } from '@/lib/marketing/funnel'
import { fmtCount, fmtMoney, fmtRate } from '@/lib/marketing/metrics'
import { getSettings, list, must } from '@/lib/marketing/service'
import {
  EVIDENCE_LABELS, EXPERIMENT_CATEGORIES,
  type Activity, type Ad, type Angle, type Asset, type Campaign, type Client, type ClientTreatment, type Concept, type Experiment, type ExperimentVariant, type Hook, type Learning, type Offer, type Task, type Treatment,
} from '@/lib/marketing/types'
import { UUID, staffOptions } from '../../campaigns/plan'
import { addVariant, evaluate, removeVariant, setExperimentStatus, updateExperiment } from '../actions'
import { DesignChoice } from '../design-choice'
import { loadExperimentFigures, type FrozenEvaluation } from '../figures'
import { CATEGORY_LABELS, EVALUATION_STATUSES, METRIC_KEY, PRIMARY_METRICS, metricIsMoney, metricLabel } from '../templates'

export const dynamic = 'force-dynamic'

const ACTIVITY_LABELS: Record<string, string> = {
  'experiment.created': 'Drafted', 'experiment.edited': 'Definition edited', 'experiment.planned': 'Planned', 'experiment.running': 'Started',
  'experiment.in_review': 'Sent for review', 'experiment.cancelled': 'Cancelled', 'experiment.draft': 'Reopened as draft',
  'experiment.variant_added': 'Variant added', 'experiment.variant_removed': 'Variant removed', 'experiment.evaluated': 'Evaluated',
}

/**
 * One experiment, from the question to the conclusion.
 *
 * The figures and the evidence assessment are support for a decision. The
 * decision is the evaluation form: a person chooses the evidence status, and
 * once they have, the figures they were looking at are frozen with it and the
 * page stops recomputing them.
 */
export default async function ExperimentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { id } = await params
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  if (!UUID.test(id)) notFound()

  const experiment = (await must(db.from('mkt_experiments').select('*').eq('id', id).maybeSingle(), 'experiment')) as unknown as Experiment | null
  if (!experiment) notFound()
  const client = (await must(db.from('mkt_clients').select('*').eq('id', experiment.client_id).maybeSingle(), 'client')) as unknown as Client | null
  if (!client) notFound()

  const today = new Date().toISOString().slice(0, 10)
  const completed = experiment.status === 'completed'
  const editable = can('write') && !completed
  const [variants, settings, people, cts, treatments, campaigns, ads, assets, offers, activity, learnings, tasks] = await Promise.all([
    list<ExperimentVariant>(db.from('mkt_experiment_variants').select('*').eq('experiment_id', id), 'variants'),
    getSettings(db),
    staffOptions(db, { id: session.id, email: session.email }),
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', client.id), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
    list<Campaign>(db.from('mkt_campaigns').select('*').eq('client_id', client.id).order('created_at', { ascending: false }), 'campaigns'),
    list<Ad>(db.from('mkt_ads').select('*').eq('client_id', client.id).order('created_at', { ascending: false }).limit(1000), 'ads'),
    list<Asset>(db.from('mkt_assets').select('*').eq('client_id', client.id).in('kind', ['image', 'video']).neq('status', 'archived').order('created_at', { ascending: false }).limit(300), 'assets'),
    list<Offer>(db.from('mkt_offers').select('*').eq('client_id', client.id).neq('status', 'retired'), 'offers'),
    list<Activity>(db.from('mkt_activity').select('*').eq('entity_type', 'experiment').eq('entity_id', id).order('created_at', { ascending: false }).limit(100), 'activity'),
    list<Learning>(db.from('mkt_learnings').select('*').eq('experiment_id', id), 'learnings'),
    list<Task>(db.from('mkt_tasks').select('*').eq('dedupe_key', `experiment-next:${id}`), 'tasks'),
  ])
  const playbookIds = cts.map((c) => c.playbook_id).filter((x): x is string => Boolean(x))
  const [angles, concepts, hooks] = playbookIds.length
    ? await Promise.all([
        list<Angle>(db.from('mkt_angles').select('*').in('playbook_id', playbookIds).order('code').limit(1000), 'angles'),
        list<Concept>(db.from('mkt_concepts').select('*').in('playbook_id', playbookIds).order('code').limit(2000), 'concepts'),
        list<Hook>(db.from('mkt_hooks').select('id, concept_id, short_code, text, archived, mkt_concepts!inner(playbook_id)').in('mkt_concepts.playbook_id', playbookIds).limit(5000), 'hooks'),
      ])
    : [[], [], []]
  const usableConcepts = concepts.filter((c) => !c.archived && (!c.client_id || c.client_id === client.id))
  const usableIds = new Set(usableConcepts.map((c) => c.id))
  const conceptOf = new Map(concepts.map((c) => [c.id, c]))
  const hookOf = new Map(hooks.map((h) => [h.id, h]))
  const personOf = new Map(people.map((p) => [p.id, p.label]))
  const concept = experiment.concept_id ? conceptOf.get(experiment.concept_id) : undefined
  const angle = experiment.angle_id ? angles.find((a) => a.id === experiment.angle_id) : undefined
  const campaign = experiment.campaign_id ? campaigns.find((c) => c.id === experiment.campaign_id) : undefined
  const ct = cts.find((c) => c.id === experiment.client_treatment_id)
  const treatment = ct ? treatments.find((t) => t.id === ct.treatment_id) : undefined

  const frozen = completed ? (experiment.evaluation as FrozenEvaluation | null) : null
  const live = completed ? null : await loadExperimentFigures(db, experiment, client, variants, settings, today)
  const assessment = frozen ? frozen.assessment ?? null : live?.assessment ?? null
  const money = (v: number | null | undefined) => fmtMoney(v, client.currency)
  const metricKey = METRIC_KEY[experiment.primary_metric]
  const showMetric = (metrics: Record<string, number | null>) => (metricKey ? (metricIsMoney(experiment.primary_metric) ? money(metrics[metricKey]) : fmtRate(metrics[metricKey])) : '—')
  const overdue = experiment.review_date && experiment.review_date <= today && ['planned', 'running', 'in_review'].includes(experiment.status)
  const usedAds = new Set(variants.map((v) => v.ad_id).filter(Boolean))
  const adChoices = [...ads.filter((a) => a.campaign_id === experiment.campaign_id), ...ads.filter((a) => a.campaign_id !== experiment.campaign_id)].filter((a) => !usedAds.has(a.id))
  const campaignName = new Map(campaigns.map((c) => [c.id, c.name]))
  const missingToStart = [
    !experiment.hypothesis.trim() && 'a hypothesis', !experiment.review_date && 'a review date', !variants.length && 'at least one variant',
  ].filter(Boolean) as string[]

  const step = (key: string, label: string, primary = false) => (
    <form action={setExperimentStatus}>
      <input type="hidden" name="id" value={experiment.id} />
      <input type="hidden" name="step" value={key} />
      <button type="submit" className={primary ? BUTTON_PRIMARY : BUTTON}>{label}</button>
    </form>
  )

  const figureRows = frozen
    ? (frozen.variants ?? []).map((v) => ({ key: v.label, label: v.label, isControl: v.is_control, adName: v.ad, delivery: v.delivery, outcomes: v.outcomes, sources: v.sources ?? [], noOutcomes: v.no_outcomes_reason, metrics: lineMetrics(v.delivery, v.outcomes) }))
    : (live?.variants ?? []).map((v) => ({ key: v.variant.id, label: v.variant.label, isControl: v.variant.is_control, adName: v.ad?.name ?? null, delivery: v.figures.delivery, outcomes: v.figures.outcomes, sources: v.sources, noOutcomes: v.noOutcomes, metrics: v.metrics }))
  const window = frozen ? frozen.window ?? null : live ? { from: live.from, to: live.to, days: live.days } : null

  return (
    <>
      <PageHeader
        title={experiment.title}
        crumbs={[['Marketing OS', '/marketing'], ['Testing lab', '/marketing/testing'], [client.name, `/marketing/testing?client=${client.code}`]]}
        lead={
          <span className="flex flex-wrap items-center gap-1.5">
            <StatusTag status={experiment.status} />
            <Tag tone={experiment.design === 'controlled' ? 'info' : 'quiet'}>{experiment.design === 'controlled' ? 'Controlled' : 'Observational'}</Tag>
            {experiment.evidence_status ? <EvidenceTag status={experiment.evidence_status} /> : null}
            <span>{CATEGORY_LABELS[experiment.category]} test · judged on {metricLabel(experiment.primary_metric).toLowerCase()}</span>
          </span>
        }
      />
      <Notice error={q.error} ok={q.ok} />
      {overdue ? <Caveat>The review date ({fmtDate(experiment.review_date)}) has passed. Look at the figures and <a href="#evaluation" className={LINK}>record an evaluation</a>, or move the review date with a reason.</Caveat> : null}

      {can('write') && !completed ? (
        <Panel title="Workflow">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {experiment.status === 'draft' ? step('plan', 'Mark as planned') : null}
              {(experiment.status === 'draft' || experiment.status === 'planned') && !missingToStart.length ? step('start', 'Start', true) : null}
              {experiment.status === 'running' ? step('review', 'Send for review', true) : null}
              {experiment.status === 'in_review' ? step('resume', 'Back to running') : null}
              {experiment.status === 'cancelled' ? step('reopen', 'Reopen as draft') : step('cancel', 'Cancel')}
            </div>
            {(experiment.status === 'draft' || experiment.status === 'planned') && missingToStart.length ? (
              <p className="text-xs text-[var(--color-muted)]">It cannot start without {missingToStart.join(', ')}.</p>
            ) : null}
            <p className="text-xs text-[var(--color-muted)]">&ldquo;Start&rdquo; records that the test is running. The ads are switched on in Ads Manager by a person.</p>
          </div>
        </Panel>
      ) : null}

      <Panel title="Definition" note={experiment.playbook_version ? `Written against playbook version ${experiment.playbook_version}.` : undefined}>
        <div className="flex flex-col gap-4">
          <dl className={GRID4}>
            <Fact label="Client"><Link href={`/marketing/clients/${client.code}`} className={LINK}>{client.name}</Link></Fact>
            <Fact label="Treatment">{treatment?.name}</Fact>
            <Fact label="Campaign">{campaign ? <Link href={`/marketing/campaigns/${campaign.id}`} className={`${LINK} break-all`}>{campaign.name}</Link> : null}</Fact>
            <Fact label="Owner">{experiment.owner_id ? personOf.get(experiment.owner_id) ?? 'A member of staff' : null}</Fact>
            <Fact label="Angle">{angle ? <Link href={hrefFor('angle', angle.id, angle.code)} className={LINK}>{angle.code} {angle.title}</Link> : null}</Fact>
            <Fact label="Concept">{concept ? <><Link href={hrefFor('concept', concept.id, concept.code)} className={LINK}>{concept.code} {concept.title}</Link>{experiment.client_treatment_id ? <> · <Link href={`/marketing/matrix/cell?ct=${experiment.client_treatment_id}&concept=${concept.id}`} className={LINK}>matrix cell</Link></> : null}</> : null}</Fact>
            <Fact label="Start date">{experiment.start_date ? fmtDate(experiment.start_date) : null}</Fact>
            <Fact label="Review date">{experiment.review_date ? fmtDate(experiment.review_date) : null}</Fact>
            <Fact label="Primary metric">{metricLabel(experiment.primary_metric)} ({PRIMARY_METRICS.find(([k]) => k === experiment.primary_metric)?.[2] ?? 'as defined by the team'})</Fact>
            <Fact label="Secondary metrics">{experiment.secondary_metrics.join(', ')}</Fact>
            <Fact label="Baseline">{experiment.baseline}</Fact>
            <Fact label="Budget">{experiment.budget === null ? null : money(experiment.budget)}</Fact>
          </dl>
          <dl className={GRID2}>
            <Fact label="Hypothesis">{experiment.hypothesis}</Fact>
            <Fact label="Objective">{experiment.objective}</Fact>
            <Fact label="Decision rule">{experiment.decision_rule}</Fact>
            <Fact label="Known confounders">{experiment.confounders}</Fact>
          </dl>
          {experiment.design === 'observational' ? (
            <Caveat>Observational design: the platform decided who saw which variant. The figures below describe what happened; a difference between variants is not a measured effect and this is not an A/B test.</Caveat>
          ) : null}

          {editable ? (
            <details className="rounded border border-[var(--color-line)]">
              <summary className="cursor-pointer px-3 py-2 text-sm">Edit definition</summary>
              <form action={updateExperiment} className="flex flex-col gap-4 border-t border-[var(--color-line)] p-3">
                <input type="hidden" name="id" value={experiment.id} />
                {experiment.status === 'running' || experiment.status === 'in_review' ? (
                  <Caveat>This experiment has started. Changing the hypothesis, the metric or the decision rule now means the result is judged against something written after the fact; the change is recorded in the timeline.</Caveat>
                ) : null}
                <div className={GRID2}>
                  <Field label="Title" wide><input name="title" required maxLength={200} defaultValue={experiment.title} className={INPUT} /></Field>
                  <Field label="Category">
                    <select name="category" defaultValue={experiment.category} className={INPUT}>
                      {EXPERIMENT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                    </select>
                  </Field>
                  <Field label="Treatment">
                    <select name="client_treatment_id" defaultValue={experiment.client_treatment_id ?? ''} className={INPUT}>
                      <option value="">No treatment</option>
                      {cts.map((c) => <option key={c.id} value={c.id}>{treatments.find((t) => t.id === c.treatment_id)?.name ?? 'Treatment'}</option>)}
                    </select>
                  </Field>
                  <Field label="Campaign">
                    <select name="campaign_id" defaultValue={experiment.campaign_id ?? ''} className={INPUT}>
                      <option value="">No campaign</option>
                      {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Angle">
                    <select name="angle_id" defaultValue={experiment.angle_id ?? ''} className={INPUT}>
                      <option value="">From the concept</option>
                      {angles.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.title}</option>)}
                    </select>
                  </Field>
                  <Field label="Concept code"><input name="concept_code" list="concept-codes" defaultValue={concept?.code ?? ''} autoComplete="off" className={INPUT} /></Field>
                  <Field label="Owner">
                    <select name="owner_id" defaultValue={experiment.owner_id ?? ''} className={INPUT}>
                      <option value="">Nobody yet</option>
                      {people.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                  </Field>
                </div>
                <DesignChoice value={experiment.design} />
                <div className={GRID2}>
                  <Field label="Hypothesis" wide><textarea name="hypothesis" defaultValue={experiment.hypothesis} className={TEXTAREA} /></Field>
                  <Field label="Objective" wide><input name="objective" defaultValue={experiment.objective} className={INPUT} /></Field>
                  <Field label="Primary metric">
                    <select name="primary_metric" defaultValue={experiment.primary_metric} className={INPUT}>
                      {PRIMARY_METRICS.map(([key, label, of]) => <option key={key} value={key}>{label} ({of})</option>)}
                    </select>
                  </Field>
                  <Field label="Secondary metrics" hint="One per line."><textarea name="secondary_metrics" defaultValue={experiment.secondary_metrics.join('\n')} className={`${INPUT} min-h-14 leading-5`} /></Field>
                  <Field label="Baseline"><input name="baseline" defaultValue={experiment.baseline ?? ''} className={INPUT} /></Field>
                  <Field label={`Budget (${client.currency})`}><input name="budget" inputMode="decimal" defaultValue={experiment.budget ?? ''} className={INPUT} /></Field>
                  <Field label="Start date"><input name="start_date" type="date" defaultValue={experiment.start_date ?? ''} className={INPUT} /></Field>
                  <Field label="Review date"><input name="review_date" type="date" defaultValue={experiment.review_date ?? ''} className={INPUT} /></Field>
                  <Field label="Decision rule" wide><textarea name="decision_rule" defaultValue={experiment.decision_rule} className={TEXTAREA} /></Field>
                  <Field label="Known confounders" wide><textarea name="confounders" defaultValue={experiment.confounders} className={`${INPUT} min-h-14 leading-5`} /></Field>
                </div>
                <div><button type="submit" className={BUTTON_PRIMARY}>Save definition</button></div>
              </form>
            </details>
          ) : null}
        </div>
      </Panel>

      <datalist id="concept-codes">{usableConcepts.map((c) => <option key={c.id} value={c.code}>{c.title}</option>)}</datalist>
      <datalist id="hook-codes">
        {hooks.map((h) => {
          const c = conceptOf.get(h.concept_id)
          return c && usableIds.has(c.id) && !h.archived ? <option key={h.id} value={`${c.code}-${h.short_code}`}>{h.text.slice(0, 90)}</option> : null
        })}
      </datalist>

      <Panel id="variants" title="Variants" note="What is being compared. A variant reads its figures from the ad linked to it.">
        <div className="flex flex-col gap-4">
          {variants.length ? (
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead><tr><th className={TH}>Variant</th><th className={TH}>Ad</th><th className={TH}>Creative</th><th className={TH}>Concept / hook</th><th className={TH}>Offer</th><th className={TH}>Note</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {variants.map((v) => {
                    const ad = ads.find((a) => a.id === v.ad_id)
                    const asset = assets.find((a) => a.id === v.asset_id)
                    const c = v.concept_id ? conceptOf.get(v.concept_id) : undefined
                    const h = v.hook_id ? hookOf.get(v.hook_id) : undefined
                    const offer = offers.find((o) => o.id === v.offer_id)
                    return (
                      <tr key={v.id}>
                        <td className={TD}><span className="font-medium">{v.label}</span> {v.is_control ? <Tag>Control</Tag> : null}</td>
                        <td className={TD}>
                          {ad ? <Link href={`/marketing/campaigns/${ad.campaign_id}#ad-${ad.id}`} className={`${LINK} break-all`}>{ad.name}</Link> : <span className="text-[var(--color-muted)]">No ad linked: no figures</span>}
                          {ad && !ad.external_id ? <p className="text-xs text-amber-800">No Meta id: no CRM outcomes</p> : null}
                        </td>
                        <td className={TD}>{asset ? <Link href={`/marketing/library/${asset.id}`} className={LINK}>{asset.code ?? asset.title}</Link> : '—'}</td>
                        <td className={TD}>{c ? `${c.code} ${c.title}` : '—'}{h ? <span className="block text-xs text-[var(--color-muted)]">{h.short_code} “{h.text.slice(0, 70)}”</span> : null}</td>
                        <td className={TD}>{offer?.title ?? '—'}</td>
                        <td className={`${TD} whitespace-pre-wrap`}>{v.note ?? '—'}</td>
                        <td className={TD}>
                          {editable ? (
                            <form action={removeVariant}>
                              <input type="hidden" name="experiment_id" value={experiment.id} />
                              <input type="hidden" name="variant_id" value={v.id} />
                              <button type="submit" className={BUTTON_DANGER}>Remove</button>
                            </form>
                          ) : null}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>No variants yet. Add each thing being compared; link the ad that carries it so its figures can be read.</Empty>
          )}

          {editable ? (
            <details className="rounded border border-[var(--color-line)]" open={!variants.length}>
              <summary className="cursor-pointer px-3 py-2 text-sm">Add variant</summary>
              <form action={addVariant} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-3">
                <input type="hidden" name="experiment_id" value={experiment.id} />
                <div className={GRID2}>
                  <Field label="Label"><input name="label" required maxLength={120} placeholder="A: current creative" className={INPUT} /></Field>
                  <Field label="Ad" hint={ads.length ? 'Ads of this client; those of the experiment\'s campaign first.' : 'This client has no ads on file yet. Add them under a campaign, or import a performance export.'}>
                    <select name="ad_id" defaultValue="" className={INPUT}>
                      <option value="">No ad yet</option>
                      {adChoices.map((a) => <option key={a.id} value={a.id}>{a.name.slice(0, 80)}{a.campaign_id !== experiment.campaign_id ? ` — ${(campaignName.get(a.campaign_id) ?? '').slice(0, 40)}` : ''}</option>)}
                    </select>
                  </Field>
                  <Field label="Creative">
                    <select name="asset_id" defaultValue="" className={INPUT}>
                      <option value="">None</option>
                      {assets.map((a) => <option key={a.id} value={a.id}>{a.code ?? a.title} ({a.status.replace('_', ' ')})</option>)}
                    </select>
                  </Field>
                  <Field label="Offer">
                    <select name="offer_id" defaultValue="" className={INPUT}>
                      <option value="">None</option>
                      {offers.map((o) => <option key={o.id} value={o.id}>{o.title} ({o.status.replace('_', ' ')})</option>)}
                    </select>
                  </Field>
                  <Field label="Concept code"><input name="concept_code" list="concept-codes" defaultValue={concept?.code ?? ''} autoComplete="off" className={INPUT} /></Field>
                  <Field label="Hook code" hint="Choosing a hook also sets its concept."><input name="hook_code" list="hook-codes" autoComplete="off" className={INPUT} /></Field>
                  <Field label="Note" wide><input name="note" className={INPUT} /></Field>
                </div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="is_control" /> This is the control (what the others are compared with)</label>
                <div><button type="submit" className={BUTTON_PRIMARY}>Add variant</button></div>
              </form>
            </details>
          ) : null}
        </div>
      </Panel>

      <Panel
        id="figures"
        title={frozen ? 'Figures at evaluation' : 'Figures'}
        note={window?.from
          ? `${fmtDate(window.from)} to ${fmtDate(window.to)}${frozen ? `, frozen ${fmtWhen(frozen.generated_at)}` : ' (to date)'}. Delivery by event date; outcomes for enquiries created in the window.`
          : 'The window opens on the start date.'}
      >
        {!window?.from ? (
          <Empty>{experiment.start_date && experiment.start_date > today ? `This experiment starts on ${fmtDate(experiment.start_date)}.` : 'Set a start date to read figures for this experiment.'}</Empty>
        ) : !figureRows.length ? (
          <Empty>There are no variants to read figures for.</Empty>
        ) : (
          <div className="flex flex-col gap-3">
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead>
                  <tr>
                    <th className={TH}>Variant</th><th className={TH}>Source</th><th className={TH}>Spend</th><th className={TH}>Impr.</th><th className={TH}>CTR</th>
                    <th className={TH}>Enquiries</th><th className={TH}>Qualified</th><th className={TH}>Booked</th><th className={TH}>Attended</th><th className={TH}>Accepted</th>
                    <th className={TH}>{metricLabel(experiment.primary_metric)}</th>
                  </tr>
                </thead>
                <tbody>
                  {figureRows.map((r) => (
                    <tr key={r.key}>
                      <td className={TD}>
                        <span className="font-medium">{r.label}</span> {r.isControl ? <Tag>Control</Tag> : null}
                        {r.adName ? <span className="block break-all text-xs text-[var(--color-muted)]">{r.adName}</span> : null}
                        {r.noOutcomes ? <span className="block text-xs text-amber-800">No CRM outcomes: {r.noOutcomes}.</span> : null}
                      </td>
                      <td className={TD}><span className="flex flex-wrap gap-1">{r.sources.length ? r.sources.map((s) => <SourceTag key={s} source={s} />) : <SourceTag source="missing" />}</span></td>
                      <td className={`${TD} tabular-nums`}>{money(r.delivery.spend)}</td>
                      <td className={`${TD} tabular-nums`}>{fmtCount(r.delivery.impressions)}</td>
                      <td className={`${TD} tabular-nums`}>{fmtRate(r.metrics.ctr)}</td>
                      <td className={`${TD} tabular-nums`}>{fmtCount(r.outcomes?.leads)}</td>
                      <td className={`${TD} tabular-nums`}>{fmtCount(r.outcomes?.qualified)}</td>
                      <td className={`${TD} tabular-nums`}>{fmtCount(r.outcomes?.booked)}</td>
                      <td className={`${TD} tabular-nums`}>{fmtCount(r.outcomes?.attended)}</td>
                      <td className={`${TD} tabular-nums`}>{fmtCount(r.outcomes?.won)}</td>
                      <td className={`${TD} tabular-nums`}>{showMetric(r.metrics)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs leading-5 text-[var(--color-muted)]">
              &ldquo;—&rdquo; means not available, not zero. Outcomes are matched to a variant only through its ad&apos;s Meta id. {metricLabel(experiment.primary_metric)}: {PRIMARY_METRICS.find(([k]) => k === experiment.primary_metric)?.[2] ?? ''}.
            </p>

            {assessment ? (
              <div className="flex flex-col gap-2 rounded border border-[var(--color-line)] p-3">
                <h3 className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                  Evidence assessment <EvidenceTag status={assessment.suggested} /> <Tag>confidence {assessment.confidence}</Tag>
                  <span className="text-xs font-normal text-[var(--color-muted)]">a suggestion from rules over these figures; a person decides</span>
                </h3>
                {experiment.design === 'observational' ? (
                  <Caveat>Observational: Meta decided which ad each person saw, so a difference between variants is not a measured effect of the creative. No comparison or significance test is offered for this design.</Caveat>
                ) : null}
                <div className={GRID2}>
                  <div>
                    <p className="text-xs font-medium text-[var(--color-muted)]">Reasons</p>
                    <ul className="list-disc pl-4 text-sm leading-6">{assessment.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-[var(--color-muted)]">Limitations</p>
                    {assessment.limitations.length
                      ? <ul className="list-disc pl-4 text-sm leading-6">{assessment.limitations.filter((l) => !(experiment.design === 'observational' && l.startsWith('Observational'))).map((l) => <li key={l}>{l}</li>)}</ul>
                      : <p className="text-sm text-[var(--color-muted)]">None recorded.</p>}
                  </div>
                </div>
                {assessment.comparison ? (
                  <div className="rounded border border-[var(--color-line)] bg-[var(--color-page)] p-3 text-sm">
                    <p className="font-medium">Comparison of {assessment.comparison.metric}</p>
                    <p className="tabular-nums">
                      {figureRows[0]?.label}: {fmtRate(assessment.comparison.a)} · {figureRows[1]?.label}: {fmtRate(assessment.comparison.b)} · z = {assessment.comparison.z.toFixed(2)}, p = {assessment.comparison.p < 0.001 ? '< 0.001' : assessment.comparison.p.toFixed(3)}
                    </p>
                    <p className="text-xs text-[var(--color-muted)]">{assessment.comparison.note} Qualified enquiries as a share of enquiries, two-sided test of two proportions.</p>
                  </div>
                ) : null}
                <p className="text-[11px] leading-4 text-[var(--color-muted)]">Thresholds come from Settings ({Object.keys(settings.thresholds ?? {}).length} values). &ldquo;Needs retesting&rdquo; is never suggested by the rules; it is a judgement a person records.</p>
              </div>
            ) : null}
          </div>
        )}
      </Panel>

      <Panel id="evaluation" title="Evaluation" note={completed ? `Recorded ${fmtWhen(experiment.evaluated_at)}${experiment.evaluated_by ? ` by ${personOf.get(experiment.evaluated_by) ?? 'a member of staff'}` : ''}.` : 'A person decides. Recording an evaluation completes the experiment and freezes the figures above with it.'}>
        {completed ? (
          <div className="flex flex-col gap-4">
            <dl className={GRID2}>
              <Fact label="Evidence status">{experiment.evidence_status ? <EvidenceTag status={experiment.evidence_status} /> : null}</Fact>
              <Fact label="Confidence">{experiment.confidence}</Fact>
              <Fact label="What happened">{experiment.result}</Fact>
              <Fact label="Decision">{experiment.decision}</Fact>
              <Fact label="Learning">{experiment.learning}</Fact>
              <Fact label="Next action">{experiment.next_action}</Fact>
            </dl>
            <ul className="flex flex-col gap-1 text-sm">
              {learnings.map((l) => (
                <li key={l.id}>
                  Learning created: <Link href={`/marketing/learnings#${l.id}`} className={LINK}>{l.title}</Link> <StatusTag status={l.status} />
                  {l.status === 'observation' ? <span className="text-xs text-[var(--color-muted)]"> an observation from one test, not master intelligence</span> : null}
                </li>
              ))}
              {tasks.map((t) => (
                <li key={t.id}>Next-action task: <Link href={`/marketing/tasks?task=${t.id}`} className={LINK}>{t.title}</Link> <StatusTag status={t.status} /></li>
              ))}
              {!learnings.length ? <li className="text-xs text-[var(--color-muted)]">No learning was written for this evaluation.</li> : null}
            </ul>
          </div>
        ) : experiment.status === 'running' || experiment.status === 'in_review' ? (
          can('write') ? (
            <form action={evaluate} className="flex flex-col gap-3">
              <input type="hidden" name="id" value={experiment.id} />
              <div className={GRID2}>
                <Field label="What happened" wide hint="In plain words, with the numbers that matter."><textarea name="result" required className={TEXTAREA} /></Field>
                <Field label="Evidence status" hint={assessment ? `The rules suggest: ${EVIDENCE_LABELS[assessment.suggested].toLowerCase()}.` : undefined}>
                  <select name="evidence_status" required defaultValue={assessment?.suggested ?? ''} className={INPUT}>
                    <option value="" disabled>Choose</option>
                    {EVALUATION_STATUSES.map((s) => <option key={s} value={s}>{EVIDENCE_LABELS[s]}</option>)}
                  </select>
                </Field>
                <Field label="Confidence" hint={experiment.design === 'observational' ? 'An observational test does not support high confidence in "validated".' : undefined}>
                  <select name="confidence" required defaultValue={assessment?.confidence ?? 'low'} className={INPUT}>
                    <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
                  </select>
                </Field>
                <Field label="Decision" wide hint="What the team will do because of this. 'Wait' is a decision."><textarea name="decision" required className={`${INPUT} min-h-14 leading-5`} /></Field>
                <Field label="Learning" wide hint="Optional. Saved as an observation linked to this experiment; it is not master intelligence unless someone with that permission approves it."><textarea name="learning" className={`${INPUT} min-h-14 leading-5`} /></Field>
                <Field label="Next action" wide hint="Optional. Becomes one task for the experiment's owner."><input name="next_action" maxLength={300} className={INPUT} /></Field>
              </div>
              {!figureRows.length || !window?.from ? <Caveat>There are no figures for this experiment. An evaluation can still be recorded, and will say so.</Caveat> : null}
              <div><button type="submit" className={BUTTON_PRIMARY}>Record evaluation and complete</button></div>
            </form>
          ) : <p className="text-sm text-[var(--color-muted)]">Your role can read experiments but not evaluate them.</p>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">{experiment.status === 'cancelled' ? 'This experiment was cancelled and has no evaluation.' : 'An experiment is evaluated once it is running.'}</p>
        )}
      </Panel>

      <Panel title="Timeline">
        {activity.length ? (
          <ol className="flex flex-col gap-1.5 text-sm">
            {activity.map((a) => (
              <li key={a.id} className="flex flex-wrap gap-x-2">
                <span className="w-32 shrink-0 text-xs tabular-nums text-[var(--color-muted)]">{fmtWhen(a.created_at)}</span>
                <span>{ACTIVITY_LABELS[a.action] ?? a.action}</span>
                <span className="text-xs text-[var(--color-muted)]">
                  {a.actor_kind === 'user' ? (a.actor_id ? personOf.get(a.actor_id) ?? 'a member of staff' : '') : a.actor_kind}
                  {typeof a.detail?.evidence_status === 'string' ? ` · ${a.detail.evidence_status.replaceAll('_', ' ')}` : ''}
                  {typeof a.detail?.from === 'string' ? ` · was ${a.detail.from.replaceAll('_', ' ')}` : ''}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">Nothing recorded yet.</p>
        )}
      </Panel>
    </>
  )
}
