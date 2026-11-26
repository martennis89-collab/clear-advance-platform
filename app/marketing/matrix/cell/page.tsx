import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  ApplicabilityTag, BUTTON_SMALL, CODE, Caveat, Empty, EvidenceTag, Fact, GRID2, LINK, Notice, OperationalTag, PageHeader, Panel, ReviewTag, SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TH, Tag, fmtDate, fmtWhen,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { hrefFor } from '@/lib/marketing/links'
import { getSettings, list } from '@/lib/marketing/service'
import { applicability, evidenceStatus, operationalStatus, type ConceptRecords } from '@/lib/marketing/status'
import {
  APPLICABILITY_LABELS, EVIDENCE_LABELS, FORMATS, OPERATIONAL_LABELS,
  type Ad, type Angle, type Asset, type Brief, type Client, type ClientTreatment, type Concept, type ConceptAngle, type EvidenceStatus, type Experiment, type OperationalStatus, type Override, type Treatment,
} from '@/lib/marketing/types'

export const dynamic = 'force-dynamic'

const isUuid = (s: string | undefined): s is string => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Which records put the operational status where it is. Mirrors the precedence in lib/marketing/status.ts. */
function whyOperational(status: OperationalStatus, r: { briefs: Brief[]; assets: Asset[]; ads: Ad[] }, planned: boolean): string {
  const ads = r.ads.filter((a) => a.publication_status !== 'archived')
  const assets = r.assets.filter((a) => a.status !== 'archived')
  const briefs = r.briefs.filter((b) => b.status !== 'archived')
  const count = <T,>(rows: T[], test: (x: T) => boolean) => rows.filter(test).length
  switch (status) {
    case 'active_delivery': return `${plural(count(ads, (a) => a.publication_status === 'published' && a.delivery_status === 'delivering'), 'ad')} published with delivery observed.`
    case 'published': return `${plural(count(ads, (a) => a.publication_status === 'published'), 'ad')} published, and delivery has not been observed for any of them. Published is not delivering.`
    case 'ready_to_publish': return `${plural(count(assets, (a) => a.status === 'ready'), 'creative')} marked ready, and no ad is published.`
    case 'approved': return `${plural(count(assets, (a) => a.status === 'approved'), 'creative')} approved, none marked ready yet.`
    case 'awaiting_review': return `${plural(count(assets, (a) => a.status === 'in_review'), 'creative')} in review, none approved yet.`
    case 'in_production': return assets.length
      ? `${plural(count(assets, (a) => a.status === 'draft' || a.status === 'revision_requested'), 'creative')} in draft or revision.`
      : `${plural(count(briefs, (b) => b.status === 'approved'), 'approved brief')} and no creative recorded yet.`
    case 'paused': return 'Every ad that ran is paused and nothing newer is being made.'
    case 'brief_created': return `${plural(briefs.length, 'brief')}, none approved, and no creative recorded.`
    case 'archived': return 'Everything linked to this concept for this client is archived.'
    case 'planned': return 'Marked as planned for this client. No brief, creative or ad exists yet.'
    default: return planned ? 'In the plan.' : 'No brief, creative or ad is linked, and it is not in the client\'s plan.'
  }
}

function whyEvidence(status: EvidenceStatus, experiments: Experiment[], staleDays: number): string {
  const evaluated = experiments.filter((e) => e.status === 'completed' && e.evidence_status && e.evaluated_at).sort((a, b) => (a.evaluated_at! < b.evaluated_at! ? 1 : -1))
  const latest = evaluated[0]
  const running = experiments.filter((e) => e.status === 'running' || e.status === 'in_review').length
  if (!latest) return running ? `${plural(running, 'experiment')} running or in review with no evaluation yet: being tested, nothing shown.` : 'No experiment on this concept for this client has been evaluated or is running.'
  const base = `The most recent evaluation is "${latest.title}" (${fmtDate(latest.evaluated_at)}), recorded as ${EVIDENCE_LABELS[latest.evidence_status!].toLowerCase()}.`
  if (status === 'needs_retesting') return `${base} That is more than ${staleDays} days ago and nothing is running, so the result needs retesting before it is relied on.`
  return base
}

/**
 * One cell of the coverage matrix, opened up: the three statuses with the
 * records each one follows from, and everything linked to this concept for
 * this client. Read-only; changes are made where the records live.
 */
export default async function MatrixCellPage({ searchParams }: { searchParams: Promise<{ ct?: string; concept?: string; error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db } = await requireMarketing()
  if (!isUuid(q.ct) || !isUuid(q.concept)) notFound()

  const [{ data: ctRow }, { data: conceptRow }] = await Promise.all([
    db.from('mkt_client_treatments').select('*').eq('id', q.ct).maybeSingle(),
    db.from('mkt_concepts').select('*').eq('id', q.concept).maybeSingle(),
  ])
  const ct = ctRow as ClientTreatment | null
  const concept = conceptRow as Concept | null
  if (!ct || !concept || concept.playbook_id !== ct.playbook_id || (concept.client_id && concept.client_id !== ct.client_id)) notFound()

  const [{ data: clientRow }, { data: treatmentRow }, { data: overrideRow }, links, briefs, assets, ads, experiments, settings] = await Promise.all([
    db.from('mkt_clients').select('*').eq('id', ct.client_id).maybeSingle(),
    db.from('mkt_treatments').select('*').eq('id', ct.treatment_id).maybeSingle(),
    db.from('mkt_client_overrides').select('*').eq('client_treatment_id', ct.id).eq('entity_type', 'concept').eq('entity_id', concept.id).maybeSingle(),
    list<ConceptAngle>(db.from('mkt_concept_angles').select('*').eq('concept_id', concept.id), 'angles'),
    list<Brief>(db.from('mkt_briefs').select('*').eq('client_id', ct.client_id).eq('concept_id', concept.id).order('created_at', { ascending: false }), 'briefs'),
    list<Asset>(db.from('mkt_assets').select('*').eq('client_id', ct.client_id).eq('concept_id', concept.id).order('created_at', { ascending: false }), 'assets'),
    list<Ad>(db.from('mkt_ads').select('*').eq('client_id', ct.client_id).eq('concept_id', concept.id).order('created_at', { ascending: false }), 'ads'),
    list<Experiment>(db.from('mkt_experiments').select('*').eq('client_id', ct.client_id).eq('concept_id', concept.id).order('created_at', { ascending: false }), 'experiments'),
    getSettings(db),
  ])
  const client = clientRow as Client | null
  const treatment = treatmentRow as Treatment | null
  if (!client || !treatment) notFound()
  const override = overrideRow as Override | null
  const angles = links.length ? await list<Angle>(db.from('mkt_angles').select('*').in('id', links.map((l) => l.angle_id)), 'angles') : []
  const campaignIds = [...new Set(ads.map((a) => a.campaign_id))]
  const campaigns = campaignIds.length ? await list<{ id: string; name: string }>(db.from('mkt_campaigns').select('id, name').in('id', campaignIds), 'campaigns') : []

  const staleDays = Number(settings.thresholds?.stale_days ?? 60)
  const planned = override?.fields?.planned === 'yes'
  const records: ConceptRecords = { briefs, assets, ads, experiments, planned }
  const derivedOperational = operationalStatus(records)
  const derivedEvidence = evidenceStatus(records, new Date().toISOString(), staleDays)
  const suits = applicability(concept, client, override)
  const wording = Object.entries(override?.fields ?? {}).filter(([key, value]) => key !== 'planned' && value)
  const tab = `/marketing/clients/${client.code}?tab=matrix&concept=${concept.id}#c-${concept.id}`

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`${concept.title} for ${client.name}`}
        lead={<><span className={CODE}>{concept.code}</span> · {treatment.name} · playbook version {ct.playbook_version}</>}
        crumbs={[['Marketing OS', '/marketing'], ['Coverage matrix', `/marketing/matrix?treatment=${treatment.code}`], [client.name, `/marketing/clients/${client.code}?tab=matrix`]]}
        actions={
          <>
            <Link href={`/marketing/studio?client=${client.code}&concept=${concept.id}`} className={BUTTON_SMALL}>Create brief</Link>
            <Link href={`/marketing/testing?new=1&client=${client.code}&concept=${concept.id}`} className={BUTTON_SMALL}>Plan experiment</Link>
            <Link href={tab} className={BUTTON_SMALL}>Client matrix tab</Link>
            <Link href={hrefFor('concept', concept.id, concept.code)} className={BUTTON_SMALL}>Master concept</Link>
            <Link href={`/marketing/performance?client=${client.code}&tab=breakdown`} className={BUTTON_SMALL}>Performance by concept</Link>
          </>
        }
      />
      <Notice error={q.error} ok={q.ok} />

      <Panel title="The concept" actions={<ReviewTag state={concept.review_state} />}>
        <dl className={GRID2}>
          <Fact label="Idea">{concept.idea}</Fact>
          <Fact label="Angles">{angles.map((a) => `${a.code} ${a.title}${links.find((l) => l.angle_id === a.id)?.is_primary ? ' (primary)' : ''}`).join('\n')}</Fact>
        </dl>
      </Panel>

      <Panel title="Three statuses, and what each follows from" note="Derived from the records below. They are separate answers and are not combined into one.">
        <div className="flex flex-col divide-y divide-[var(--color-line)]">
          <div className="flex flex-col gap-1.5 pb-3">
            <p className="flex flex-wrap items-center gap-1.5 text-sm"><span className="w-28 text-xs text-[var(--color-muted)]">Operational</span><OperationalTag status={override?.manual_operational ?? derivedOperational} manual={Boolean(override?.manual_operational)} /></p>
            {override?.manual_operational ? (
              <p className="text-sm text-amber-900">Set by hand. Reason: {override.manual_reason ?? 'none recorded'}. The records alone would give &ldquo;{OPERATIONAL_LABELS[derivedOperational]}&rdquo;: {whyOperational(derivedOperational, { briefs, assets, ads }, planned)}</p>
            ) : <p className="text-sm">{whyOperational(derivedOperational, { briefs, assets, ads }, planned)}</p>}
          </div>
          <div className="flex flex-col gap-1.5 py-3">
            <p className="flex flex-wrap items-center gap-1.5 text-sm"><span className="w-28 text-xs text-[var(--color-muted)]">Evidence</span><EvidenceTag status={override?.manual_evidence ?? derivedEvidence} manual={Boolean(override?.manual_evidence)} /></p>
            {override?.manual_evidence ? (
              <p className="text-sm text-amber-900">Set by hand. Reason: {override.manual_reason ?? 'none recorded'}. The records alone would give &ldquo;{EVIDENCE_LABELS[derivedEvidence]}&rdquo;: {whyEvidence(derivedEvidence, experiments, staleDays)}</p>
            ) : <p className="text-sm">{whyEvidence(derivedEvidence, experiments, staleDays)}</p>}
          </div>
          <div className="flex flex-col gap-1.5 pt-3">
            <p className="flex flex-wrap items-center gap-1.5 text-sm"><span className="w-28 text-xs text-[var(--color-muted)]">Applicability</span><ApplicabilityTag status={suits.status} reason={suits.reason} /></p>
            <p className="text-sm">
              {suits.decidedBy === 'person'
                ? `Decided by a person: ${APPLICABILITY_LABELS[suits.status].toLowerCase()}. Reason: ${suits.reason ?? 'none recorded'}.`
                : suits.status === 'requires_review'
                  ? `By rule: ${suits.reason}. Verify the fact on the client's Profile tab, or decide by hand on the client's Matrix tab.`
                  : concept.requires.length
                    ? 'By rule: every fact this concept needs is verified for this client.'
                    : 'By rule: this concept needs no verified fact.'}
            </p>
          </div>
        </div>
      </Panel>

      <Panel title="Client overrides" note="What this client changed about the inherited concept. The master concept is not edited." actions={<Link href={tab} className={LINK}>Change on the client&apos;s Matrix tab</Link>}>
        {!override || (!override.applicability && !override.manual_operational && !override.manual_evidence && !wording.length && !planned) ? (
          <p className="text-sm text-[var(--color-muted)]">None. This client uses the master concept as it is, and every status follows the records.</p>
        ) : (
          <dl className={GRID2}>
            {override.applicability ? <Fact label="Applicability decided by hand">{`${APPLICABILITY_LABELS[override.applicability]} — ${override.applicability_reason ?? 'no reason recorded'}`}</Fact> : null}
            {override.manual_operational || override.manual_evidence ? (
              <Fact label="Status set by hand">
                {[override.manual_operational && `Operational: ${OPERATIONAL_LABELS[override.manual_operational]}`, override.manual_evidence && `Evidence: ${EVIDENCE_LABELS[override.manual_evidence]}`, `Reason: ${override.manual_reason ?? 'none recorded'}`].filter(Boolean).join('\n')}
              </Fact>
            ) : null}
            {planned ? <Fact label="Plan">In this client&apos;s plan</Fact> : null}
            {wording.map(([key, value]) => <Fact key={key} label={`Client wording: ${key.replaceAll('_', ' ')}`}>{value}</Fact>)}
            <Fact label="Last changed">{fmtWhen(override.updated_at)}</Fact>
          </dl>
        )}
      </Panel>

      <Panel title={`Briefs (${briefs.length})`}>
        {briefs.length === 0 ? (
          <Empty action={<Link href={`/marketing/studio?client=${client.code}&concept=${concept.id}`} className={LINK}>Create a brief</Link>}>No brief for this concept and client. A brief is the first record that moves the operational status.</Empty>
        ) : (
          <div className={TABLE_WRAP}><table className={TABLE}>
            <thead><tr><th className={TH}>Brief</th><th className={TH}>Format</th><th className={TH}>Status</th><th className={`${TH} text-right`}>Playbook version</th><th className={TH}>Created</th></tr></thead>
            <tbody>{briefs.map((b) => (
              <tr key={b.id}>
                <td className={TD}><Link href={hrefFor('brief', b.id)} className={LINK}>{b.title}</Link><div className="mt-0.5"><span className={CODE}>{b.code}</span></div></td>
                <td className={TD}>{FORMATS[b.format]?.label ?? b.format}</td>
                <td className={TD}><StatusTag status={b.status} /></td>
                <td className={`${TD} text-right tabular-nums`}>{b.playbook_version === null ? '—' : `v${b.playbook_version}`}</td>
                <td className={`${TD} whitespace-nowrap`}>{fmtDate(b.created_at)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>

      <Panel title={`Creatives (${assets.length})`}>
        {assets.length === 0 ? <p className="text-sm text-[var(--color-muted)]">No creative is linked. Creatives recorded against a brief of this concept appear here.</p> : (
          <div className={TABLE_WRAP}><table className={TABLE}>
            <thead><tr><th className={TH}>Creative</th><th className={TH}>Kind</th><th className={TH}>Status</th><th className={TH}>Rights</th><th className={TH}>Created</th></tr></thead>
            <tbody>{assets.map((a) => (
              <tr key={a.id}>
                <td className={TD}><Link href={hrefFor('asset', a.id)} className={LINK}>{a.title}</Link>{a.code ? <div className="mt-0.5"><span className={CODE}>{a.code}</span></div> : null}</td>
                <td className={TD}>{a.kind}</td>
                <td className={TD}><StatusTag status={a.status} /></td>
                <td className={TD}>{a.rights_confirmed ? <Tag tone="good">Confirmed</Tag> : <Tag tone="wait">Not confirmed</Tag>}</td>
                <td className={`${TD} whitespace-nowrap`}>{fmtDate(a.created_at)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>

      <Panel title={`Ads (${ads.length})`} note="Publication and delivery are two facts. An ad counts as delivering only when delivery was observed in figures or confirmed by a person.">
        {ads.length === 0 ? <p className="text-sm text-[var(--color-muted)]">No ad is linked. Ads are linked to a concept on the campaign page, or by their name when figures are imported.</p> : (
          <div className={TABLE_WRAP}><table className={TABLE}>
            <thead><tr><th className={TH}>Ad</th><th className={TH}>Campaign</th><th className={TH}>Publication</th><th className={TH}>Delivery</th><th className={TH}>First / last delivery</th><th className={TH}>Status source</th></tr></thead>
            <tbody>{ads.map((a) => (
              <tr key={a.id}>
                <td className={TD}><Link href={hrefFor('ad', a.id, a.campaign_id)} className={LINK}>{a.name}</Link></td>
                <td className={TD}>{campaigns.find((c) => c.id === a.campaign_id)?.name ?? '—'}</td>
                <td className={TD}><StatusTag status={a.publication_status} /></td>
                <td className={TD}>{a.delivery_status === 'delivering' ? <Tag tone="good">Delivering</Tag> : a.delivery_status === 'unknown' ? <Tag tone="wait">Unknown</Tag> : <Tag>{a.delivery_status === 'no_delivery' ? 'No delivery' : 'Stopped'}</Tag>}</td>
                <td className={`${TD} whitespace-nowrap`}>{fmtDate(a.first_delivery_on)} / {fmtDate(a.last_delivery_on)}</td>
                <td className={TD}><SourceTag source={a.status_source} /></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>

      <Panel title={`Experiments (${experiments.length})`} note="Only an evaluated experiment moves the evidence status.">
        {experiments.length === 0 ? (
          <Empty action={<Link href={`/marketing/testing?new=1&client=${client.code}&concept=${concept.id}`} className={LINK}>Plan an experiment</Link>}>No experiment for this concept and client, so its evidence is untested.</Empty>
        ) : (
          <>
            <div className={TABLE_WRAP}><table className={TABLE}>
              <thead><tr><th className={TH}>Experiment</th><th className={TH}>Design</th><th className={TH}>Status</th><th className={TH}>Evidence</th><th className={TH}>Confidence</th><th className={TH}>Evaluated</th></tr></thead>
              <tbody>{experiments.map((e) => (
                <tr key={e.id}>
                  <td className={TD}><Link href={hrefFor('experiment', e.id)} className={LINK}>{e.title}</Link></td>
                  <td className={TD}>{e.design === 'controlled' ? 'Controlled' : 'Observational'}</td>
                  <td className={TD}><StatusTag status={e.status} /></td>
                  <td className={TD}>{e.evidence_status ? <EvidenceTag status={e.evidence_status} /> : <span className="text-[var(--color-muted)]">Not evaluated</span>}</td>
                  <td className={TD}>{e.confidence ?? '—'}</td>
                  <td className={`${TD} whitespace-nowrap`}>{fmtDate(e.evaluated_at)}</td>
                </tr>
              ))}</tbody>
            </table></div>
            {experiments.some((e) => e.design === 'observational') ? <div className="mt-3"><Caveat>Observational experiments compare what the platform chose to deliver. They are not split tests and their results are read with that limit.</Caveat></div> : null}
          </>
        )}
      </Panel>
    </div>
  )
}
