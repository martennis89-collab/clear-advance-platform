import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Empty, Fact, Field, Figure, GRID2, GRID4, INPUT, LINK, Notice, PageHeader, Panel,
  SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate, fmtWhen,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { hrefFor } from '@/lib/marketing/links'
import { recommend } from '@/lib/marketing/evidence'
import { loadClientPerformance, resolvePeriod, type AdLine } from '@/lib/marketing/funnel'
import { DEFINITIONS, fmtCount, fmtMoney, fmtRate, maturityNote } from '@/lib/marketing/metrics'
import { adSetName, campaignName } from '@/lib/marketing/naming'
import { getSettings, list, must } from '@/lib/marketing/service'
import { CAMPAIGN_DELIVERY_LABELS, campaignDelivery } from '@/lib/marketing/status'
import type { Ad, Angle, Asset, Campaign, Client, ClientTreatment, Concept, Hook, Treatment } from '@/lib/marketing/types'
import { PeriodForm } from '../../performance/period-form'
import { addAd, applyRecommendedName, classifyAd, confirmAdStatus, markCampaignReviewed, removeAd, saveChecklist, saveDayFigures, setCampaignStatus, updateCampaign } from '../actions'
import { CHECKLIST, DEFAULT_STRUCTURE, DELIVERY, PLATFORMS, PUBLICATION, STRUCTURE_FIELDS, UUID, checklistDone, isExternal, labelOf, staffOptions } from '../plan'

export const dynamic = 'force-dynamic'

const PUBLICATION_TONE = { not_published: 'quiet', published: 'wait', paused: 'quiet', archived: 'quiet', unknown: 'quiet' } as const
const DELIVERY_TONE = { unknown: 'quiet', no_delivery: 'wait', delivering: 'good', stopped: 'quiet' } as const

/**
 * One campaign: its plan, its launch checklist, its ads and what they did.
 *
 * The page keeps three things apart that are easy to blur. A plan is what the
 * team intends. A status is what a person saw in Ads Manager, or what an
 * imported file implies. A figure is what the platform or the CRM counted.
 * None of them is produced by this application acting on Meta.
 */
export default async function CampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ range?: string; from?: string; to?: string; error?: string; ok?: string }> }) {
  const { id } = await params
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  if (!UUID.test(id)) notFound()

  const campaign = (await must(db.from('mkt_campaigns').select('*').eq('id', id).maybeSingle(), 'campaign')) as unknown as Campaign | null
  if (!campaign) notFound()
  const client = (await must(db.from('mkt_clients').select('*').eq('id', campaign.client_id).maybeSingle(), 'client')) as unknown as Client | null
  if (!client) notFound()

  const today = new Date().toISOString().slice(0, 10)
  const period = resolvePeriod(q, today)
  const [cts, treatments, settings, people, assets, performance] = await Promise.all([
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', client.id), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
    getSettings(db),
    staffOptions(db, { id: session.id, email: session.email }),
    list<Asset>(db.from('mkt_assets').select('*').eq('client_id', client.id).in('kind', ['image', 'video']).neq('status', 'archived').order('created_at', { ascending: false }).limit(300), 'assets'),
    loadClientPerformance(db, client, period.from, period.to),
  ])
  const playbookIds = cts.map((c) => c.playbook_id).filter((x): x is string => Boolean(x))
  const [concepts, angles, hooks] = playbookIds.length
    ? await Promise.all([
        list<Concept>(db.from('mkt_concepts').select('*').in('playbook_id', playbookIds).eq('archived', false).order('code').limit(2000), 'concepts'),
        list<Angle>(db.from('mkt_angles').select('*').in('playbook_id', playbookIds).limit(1000), 'angles'),
        // Filtered through the concept, so the request does not carry hundreds of ids.
        list<Hook>(db.from('mkt_hooks').select('id, concept_id, short_code, text, archived, mkt_concepts!inner(playbook_id)').in('mkt_concepts.playbook_id', playbookIds).eq('archived', false).limit(5000), 'hooks'),
      ])
    : [[], [], []]
  const usableConcepts = concepts.filter((c) => !c.client_id || c.client_id === client.id)
  const usableIds = new Set(usableConcepts.map((c) => c.id))
  const conceptOf = new Map(concepts.map((c) => [c.id, c]))
  const angleOf = new Map(angles.map((a) => [a.id, a]))
  const hookOf = new Map(hooks.map((h) => [h.id, h]))
  const assetOf = new Map(assets.map((a) => [a.id, a]))
  const personOf = new Map(people.map((p) => [p.id, p.label]))

  const line = performance.campaigns.find((c) => c.campaign.id === campaign.id)
  const adLines = performance.ads.filter((a) => a.ad.campaign_id === campaign.id)
  const ads = adLines.map((a) => a.ad)
  const thresholds = settings.thresholds ?? {}

  const ct = cts.find((c) => c.id === campaign.client_treatment_id)
  const treatment = ct ? treatments.find((t) => t.id === ct.treatment_id) : undefined
  const recommendedCampaign = treatment ? campaignName(settings.agency_code, client.code, treatment.code, campaign.objective, campaign.geo) : null
  const recommendedAdSet = treatment ? adSetName(settings.agency_code, client.code, treatment.code, 'BROAD', campaign.geo) : null
  const done = checklistDone(campaign)
  const complete = done === CHECKLIST.length
  const external = isExternal(campaign)
  const delivery = campaignDelivery(ads)
  const money = (v: number | null | undefined) => fmtMoney(v, client.currency)
  const here = `/marketing/campaigns/${campaign.id}${period.key === '30' ? '' : `?range=${period.key}${period.key === 'custom' ? `&from=${period.from}&to=${period.to}` : ''}`}`
  const selectable = assets.filter((a) => a.status === 'approved' || a.status === 'ready')
  const notYet = assets.filter((a) => a.status !== 'approved' && a.status !== 'ready')

  const dryRun = {
    endpoint: 'NOT CALLED',
    campaign: {
      name: recommendedCampaign ?? campaign.name,
      objective: campaign.objective,
      status: 'PAUSED',
      special_ad_categories: 'TO BE DECIDED BY A PERSON',
    },
    ad_set: { name: recommendedAdSet ?? 'TO BE NAMED', status: 'PAUSED', daily_budget: campaign.daily_budget, targeting_note: campaign.geo, eligibility_note: campaign.eligibility, optimisation_event: campaign.conversion_event },
    ads: ads.map((a) => ({ name: a.name, status: 'PAUSED', creative_ref: a.asset_id ? assetOf.get(a.asset_id)?.code ?? null : null, landing_url: campaign.landing_url })),
  }

  const step = (key: string, label: string, primary = false) => (
    <form action={setCampaignStatus}>
      <input type="hidden" name="id" value={campaign.id} />
      <input type="hidden" name="step" value={key} />
      <button type="submit" className={primary ? BUTTON_PRIMARY : BUTTON}>{label}</button>
    </form>
  )

  return (
    <>
      <PageHeader
        title={campaign.name}
        crumbs={[['Marketing OS', '/marketing'], ['Campaigns', '/marketing/campaigns'], [client.name, `/marketing/campaigns?client=${client.code}`]]}
        lead={
          <span className="flex flex-wrap items-center gap-1.5">
            <StatusTag status={campaign.status} /> <SourceTag source={campaign.data_source} />
            {external ? <Tag tone="wait">Externally live, not internally approved</Tag> : null}
            <span>{labelOf(PLATFORMS, campaign.platform)} · {campaign.objective}{treatment ? ` · ${treatment.name}` : ''}</span>
          </span>
        }
        actions={<Link href={`/marketing/performance?client=${client.code}`} className={BUTTON}>Client performance</Link>}
      />
      <Notice error={q.error} ok={q.ok} />

      {external ? (
        <Caveat>
          <strong>Externally live &mdash; not internally approved.</strong> This campaign was already running at the platform when {campaign.data_source === 'sync' ? 'a sync' : 'an import'} first recorded it. Nobody here approved it, and it is never shown as approved. A person can record that they have reviewed it, pause or archive our record of it, or adopt it into the workflow, after which it is published again only once an approver approves it.
          {campaign.external_status ? <> The platform last said: <span className={CODE}>{campaign.external_status}</span>.</> : null}
        </Caveat>
      ) : null}

      <Panel title="Workflow" note="Each step records a decision or a statement by a person. None of them changes anything in Ads Manager.">
        <div className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            <StatusTag status={campaign.status} />
            <Tag tone={delivery === 'delivering' ? 'good' : 'quiet'} title="Read from the delivery of this campaign's ads; not a stored status.">{CAMPAIGN_DELIVERY_LABELS[delivery]}</Tag>
            {campaign.origin === 'external' ? <Tag tone={campaign.review_status === 'reviewed' ? 'info' : 'wait'}>{campaign.review_status === 'reviewed' ? 'Reviewed (not approval)' : 'Not reviewed'}</Tag> : null}
            {campaign.adopted_at ? <span className="text-xs text-[var(--color-muted)]">Adopted into the workflow {fmtWhen(campaign.adopted_at)}</span> : null}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {external ? (
              <>
                {can('approve') && campaign.review_status !== 'reviewed' ? (
                  <form action={markCampaignReviewed}>
                    <input type="hidden" name="id" value={campaign.id} />
                    <button type="submit" className={BUTTON}>Mark reviewed</button>
                  </form>
                ) : null}
                {can('write') && campaign.status !== 'archived' ? step('adopt', 'Adopt into workflow', true) : null}
                {can('write') && campaign.status === 'published' ? step('pause', 'Pause') : null}
                {can('write') && campaign.status === 'paused' ? step('resume', 'Resume') : null}
                {can('write') && campaign.status !== 'archived' ? step('archive', 'Archive') : null}
              </>
            ) : (
              <>
                {can('write') && campaign.status === 'draft' ? step('submit', 'Send for approval', true) : null}
                {can('approve') && campaign.status === 'awaiting_approval' && complete ? step('approve', 'Approve', true) : null}
                {can('write') && campaign.status === 'approved' ? step('ready', 'Mark ready', true) : null}
                {can('write') && campaign.status === 'ready' ? step('publish', 'Record as published', true) : null}
                {can('write') && campaign.status === 'published' ? step('pause', 'Pause') : null}
                {can('write') && campaign.status === 'paused' ? step('resume', 'Resume') : null}
                {can('write') && campaign.status !== 'archived' && campaign.status !== 'draft' ? step('draft', 'Return to draft') : null}
                {can('write') && campaign.status !== 'archived' ? step('archive', 'Archive') : null}
                {can('write') && campaign.status === 'archived' ? step('draft', 'Return to draft') : null}
              </>
            )}
          </div>
          <ul className="flex flex-col gap-1 text-xs leading-5 text-[var(--color-muted)]">
            {!external && (campaign.status === 'draft' || campaign.status === 'awaiting_approval') && !complete ? (
              <li>Approval is refused until every item of the <a href="#checklist" className={LINK}>launch checklist</a> is ticked ({done} of {CHECKLIST.length} done).</li>
            ) : null}
            {!external && campaign.status === 'awaiting_approval' && complete && !can('approve') ? <li>The checklist is complete. Approving the plan needs the approve permission.</li> : null}
            <li>&ldquo;Record as published&rdquo; records that the team published it in Ads Manager; this application does not publish. Pause and Resume likewise record what was done there.</li>
            <li>Whether the campaign is delivering is read from its ads, not from this status: published is not delivering.</li>
            {campaign.approved_by ? <li>Approved by {personOf.get(campaign.approved_by) ?? 'a member of staff'}.</li> : null}
            {campaign.reviewed_by ? <li>Reviewed by {personOf.get(campaign.reviewed_by) ?? 'a member of staff'}{campaign.reviewed_at ? `, ${fmtWhen(campaign.reviewed_at)}` : ''}. A review is not approval.</li> : null}
          </ul>
        </div>
      </Panel>

      <Panel title="Plan" note={`Last changed ${fmtWhen(campaign.updated_at)}`}>
        <div className="flex flex-col gap-4">
          <dl className={GRID4}>
            <Fact label="Client"><Link href={`/marketing/clients/${client.code}`} className={LINK}>{client.name}</Link></Fact>
            <Fact label="Treatment">{treatment?.name}</Fact>
            <Fact label="Monthly budget">{campaign.monthly_budget === null ? null : money(campaign.monthly_budget)}</Fact>
            <Fact label="Daily budget">{campaign.daily_budget === null ? null : money(campaign.daily_budget)}</Fact>
            <Fact label="Geographic targeting">{campaign.geo}</Fact>
            <Fact label="Eligibility constraints">{campaign.eligibility}</Fact>
            <Fact label="Launch date">{campaign.launch_date ? fmtDate(campaign.launch_date) : null}</Fact>
            <Fact label="Review date">{campaign.review_date ? fmtDate(campaign.review_date) : null}</Fact>
            <Fact label="Landing URL">{campaign.landing_url ? <a href={campaign.landing_url} className={`${LINK} break-all`} rel="noreferrer noopener" target="_blank">{campaign.landing_url}</a> : null}</Fact>
            <Fact label="Conversion event">{campaign.conversion_event}</Fact>
            <Fact label="Owner">{campaign.owner_id ? personOf.get(campaign.owner_id) ?? 'A member of staff' : null}</Fact>
            <Fact label="Meta campaign id">{campaign.external_id ? <span className={CODE}>{campaign.external_id}</span> : null}</Fact>
          </dl>
          <dl className={GRID2}>
            <Fact label="Tracking note">{campaign.tracking_note}</Fact>
            <Fact label="Risks">{campaign.risks}</Fact>
          </dl>
          <div>
            <h3 className="mb-2 text-xs font-medium text-[var(--color-muted)]">Architecture</h3>
            <dl className={GRID2}>
              {STRUCTURE_FIELDS.map(([key, label]) => <Fact key={key} label={label}>{campaign.structure?.[key]}</Fact>)}
            </dl>
            {campaign.data_source !== 'manual' && !Object.values(campaign.structure ?? {}).some(Boolean) ? (
              <p className="mt-2 text-xs text-[var(--color-muted)]">This campaign arrived from an {campaign.data_source === 'import' ? 'imported file' : 'account sync'}, which carries figures and names but no plan. Fill the plan in below if the team runs it.</p>
            ) : null}
          </div>

          {can('write') ? (
            <details className="rounded border border-[var(--color-line)]">
              <summary className="cursor-pointer px-3 py-2 text-sm">Edit plan</summary>
              <form action={updateCampaign} className="flex flex-col gap-4 border-t border-[var(--color-line)] p-3">
                <input type="hidden" name="id" value={campaign.id} />
                <div className={GRID2}>
                  <Field label="Campaign name" wide><input name="name" required defaultValue={campaign.name} className={INPUT} maxLength={200} /></Field>
                  <Field label="Treatment">
                    <select name="client_treatment_id" defaultValue={campaign.client_treatment_id ?? ''} className={INPUT}>
                      <option value="">No treatment</option>
                      {cts.map((c) => <option key={c.id} value={c.id}>{treatments.find((t) => t.id === c.treatment_id)?.name ?? 'Treatment'}</option>)}
                    </select>
                  </Field>
                  <Field label="Platform">
                    <select name="platform" defaultValue={campaign.platform} className={INPUT}>
                      {PLATFORMS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                  </Field>
                  <Field label="Objective"><input name="objective" defaultValue={campaign.objective} className={INPUT} /></Field>
                  <Field label="Meta campaign id" hint="The id from Ads Manager. Enquiries are matched to this campaign by it, exactly."><input name="external_id" defaultValue={campaign.external_id ?? ''} className={INPUT} /></Field>
                  <Field label="Geographic targeting"><input name="geo" defaultValue={campaign.geo ?? ''} className={INPUT} /></Field>
                  <Field label="Eligibility constraints"><input name="eligibility" defaultValue={campaign.eligibility ?? ''} className={INPUT} /></Field>
                  <Field label={`Monthly budget (${client.currency})`}><input name="monthly_budget" inputMode="decimal" defaultValue={campaign.monthly_budget ?? ''} className={INPUT} /></Field>
                  <Field label={`Daily budget (${client.currency})`}><input name="daily_budget" inputMode="decimal" defaultValue={campaign.daily_budget ?? ''} className={INPUT} /></Field>
                  <Field label="Landing URL"><input name="landing_url" type="url" defaultValue={campaign.landing_url ?? ''} className={INPUT} /></Field>
                  <Field label="Conversion event"><input name="conversion_event" defaultValue={campaign.conversion_event ?? ''} className={INPUT} /></Field>
                  <Field label="Launch date"><input name="launch_date" type="date" defaultValue={campaign.launch_date ?? ''} className={INPUT} /></Field>
                  <Field label="Review date"><input name="review_date" type="date" defaultValue={campaign.review_date ?? ''} className={INPUT} /></Field>
                  <Field label="Owner">
                    <select name="owner_id" defaultValue={campaign.owner_id ?? ''} className={INPUT}>
                      <option value="">Nobody yet</option>
                      {people.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                  </Field>
                  <Field label="Tracking note"><input name="tracking_note" defaultValue={campaign.tracking_note ?? ''} className={INPUT} /></Field>
                  <Field label="Risks" wide><textarea name="risks" defaultValue={campaign.risks ?? ''} className={TEXTAREA} /></Field>
                  {STRUCTURE_FIELDS.map(([key, label]) => (
                    <Field key={key} label={label} wide={key === 'exceptions'} hint={key === 'ad_sets' ? 'The default is one consolidated ad set. An ad set per angle is an exception and needs its reasoning below.' : undefined}>
                      <textarea name={`structure_${key}`} defaultValue={campaign.structure?.[key] ?? (campaign.data_source === 'manual' ? '' : DEFAULT_STRUCTURE[key])} className={`${INPUT} min-h-14 leading-5`} />
                    </Field>
                  ))}
                </div>
                <div><button type="submit" className={BUTTON_PRIMARY}>Save plan</button></div>
              </form>
            </details>
          ) : null}
        </div>
      </Panel>

      <Panel id="checklist" title="Launch checklist" note={`${done} of ${CHECKLIST.length} confirmed. Each item is confirmed by a person who looked; nothing here is checked automatically.`}>
        <form action={saveChecklist} className="flex flex-col gap-3">
          <input type="hidden" name="id" value={campaign.id} />
          <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
            {CHECKLIST.map(([key, label]) => (
              <li key={key}>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name={`check_${key}`} defaultChecked={campaign.checklist?.[key] === true} disabled={!can('write')} className="mt-0.5" />
                  <span>{label}</span>
                </label>
              </li>
            ))}
          </ul>
          {can('write') ? <div><button type="submit" className={BUTTON}>Save checklist</button></div> : null}
        </form>
      </Panel>

      <Panel title="Preview" note="What the team will build in Ads Manager, with the names the convention recommends.">
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col gap-1 text-sm">
            <li>
              <span className="text-xs text-[var(--color-muted)]">Campaign</span>{' '}
              <span className={`${CODE} break-all`}>{recommendedCampaign ?? campaign.name}</span>
              {recommendedCampaign && recommendedCampaign !== campaign.name ? <span className="text-xs text-[var(--color-muted)]"> (recommended; currently &ldquo;{campaign.name}&rdquo;)</span> : null}
              <ul className="ml-4 mt-1 flex flex-col gap-1 border-l border-[var(--color-line)] pl-3">
                <li>
                  <span className="text-xs text-[var(--color-muted)]">Ad set</span>{' '}
                  <span className={`${CODE} break-all`}>{recommendedAdSet ?? 'choose a treatment to get a recommended name'}</span>
                  <span className="text-xs text-[var(--color-muted)]"> {campaign.structure?.ad_sets ? `· ${campaign.structure.ad_sets}` : ''}</span>
                  <ul className="ml-4 mt-1 flex flex-col gap-1 border-l border-[var(--color-line)] pl-3">
                    {ads.length ? ads.map((a) => {
                      const concept = a.concept_id ? conceptOf.get(a.concept_id) : undefined
                      return (
                        <li key={a.id}>
                          <span className="text-xs text-[var(--color-muted)]">Ad</span> <a href={`#ad-${a.id}`} className={`${CODE} break-all`}>{a.name}</a>
                          <span className="text-xs text-[var(--color-muted)]"> {concept ? `· ${concept.code} ${concept.title}` : '· unclassified'}</span>
                        </li>
                      )
                    }) : <li className="text-xs text-[var(--color-muted)]">No ads yet. Add the approved creatives below.</li>}
                  </ul>
                </li>
              </ul>
            </li>
          </ul>
          {can('write') && recommendedCampaign && recommendedCampaign !== campaign.name ? (
            <form action={applyRecommendedName}>
              <input type="hidden" name="id" value={campaign.id} />
              <button type="submit" className={BUTTON_SMALL}>Use the recommended campaign name here</button>
            </form>
          ) : null}
          <details className="rounded border border-[var(--color-line)]">
            <summary className="cursor-pointer px-3 py-2 text-sm">Meta dry-run payload</summary>
            <div className="flex flex-col gap-2 border-t border-[var(--color-line)] p-3">
              <Caveat>Dry run. Nothing is sent to Meta. Writing to Meta is not implemented in this application.</Caveat>
              <p className="text-xs leading-5 text-[var(--color-muted)]">
                This is what a create call would carry if one existed, so the plan can be read the way Ads Manager will ask for it. Everything is PAUSED. The special ad category is left for a person to decide: it depends on the creative and the offer, and choosing wrongly gets an account restricted.
              </p>
              <pre className="overflow-x-auto rounded bg-[var(--color-page)] p-3 text-[11px] leading-4">{JSON.stringify(dryRun, null, 2)}</pre>
            </div>
          </details>
        </div>
      </Panel>

      <Panel
        id="ads"
        title="Ads"
        note="An ad is the published entity that carries one creative. Publication and delivery are recorded separately: published is not delivering."
      >
        <div className="flex flex-col gap-4">
          {adLines.length ? (
            <ul className="flex flex-col divide-y divide-[var(--color-line)]">
              {adLines.map((l) => (
                <AdRow
                  key={l.ad.id} line={l} back={`${here}#ad-${l.ad.id}`} canWrite={can('write')} money={money} today={today}
                  concept={l.ad.concept_id ? conceptOf.get(l.ad.concept_id) : undefined} angle={l.ad.angle_id ? angleOf.get(l.ad.angle_id) : undefined}
                  hook={l.ad.hook_id ? hookOf.get(l.ad.hook_id) : undefined} asset={l.ad.asset_id ? assetOf.get(l.ad.asset_id) : undefined}
                  confirmedBy={l.ad.status_confirmed_by ? personOf.get(l.ad.status_confirmed_by) ?? 'a member of staff' : null}
                  selectable={selectable}
                  suggestions={l.rows.length ? recommend(l.delivery, l.outcomes, thresholds) : []} hasCrm={performance.hasCrm}
                />
              ))}
            </ul>
          ) : (
            <Empty>No ads are recorded for this campaign. Add one for each creative the team publishes, or import a performance export and the ads in it appear here.</Empty>
          )}

          <datalist id="concept-codes">
            {usableConcepts.map((c) => <option key={c.id} value={c.code}>{c.title}</option>)}
          </datalist>
          <datalist id="hook-codes">
            {hooks.map((h) => {
              const c = conceptOf.get(h.concept_id)
              return c && usableIds.has(c.id) ? <option key={h.id} value={`${c.code}-${h.short_code}`}>{h.text.slice(0, 90)}</option> : null
            })}
          </datalist>

          {can('write') ? (
            <details className="rounded border border-[var(--color-line)]" open={!adLines.length}>
              <summary className="cursor-pointer px-3 py-2 text-sm">Add ad</summary>
              <form action={addAd} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-3">
                <input type="hidden" name="campaign_id" value={campaign.id} />
                <div className={GRID2}>
                  <Field label="Creative" hint="Only approved creatives can be chosen. The brief, concept, angle and hook are taken from the creative.">
                    <select name="asset_id" defaultValue="" className={INPUT}>
                      <option value="">No creative (link a concept by hand)</option>
                      {selectable.map((a) => <option key={a.id} value={a.id}>{a.code ?? a.title}{a.code ? ` — ${a.title}` : ''}</option>)}
                    </select>
                  </Field>
                  <Field label="Ad name" hint="Leave empty to use the creative's code.">
                    <input name="name" className={INPUT} maxLength={200} />
                  </Field>
                  <ConceptFields />
                  <Field label="Meta ad id" hint="Enquiries are matched to this ad by this id, exactly. Without it the ad shows delivery but no CRM outcomes."><input name="external_id" className={INPUT} /></Field>
                  <Field label="Ad set name"><input name="adset_name" defaultValue={recommendedAdSet ?? ''} className={INPUT} /></Field>
                  <Field label="Meta ad set id"><input name="adset_external_id" className={INPUT} /></Field>
                </div>
                {notYet.length ? (
                  <details className="text-xs text-[var(--color-muted)]">
                    <summary className="cursor-pointer">{notYet.length} creative{notYet.length === 1 ? '' : 's'} not yet approved</summary>
                    <ul className="mt-1 flex flex-col gap-0.5">
                      {notYet.slice(0, 40).map((a) => (
                        <li key={a.id}><Link href={`/marketing/library/${a.id}`} className={LINK}>{a.code ?? a.title}</Link> · {a.status.replace('_', ' ')}</li>
                      ))}
                    </ul>
                  </details>
                ) : null}
                {!selectable.length ? <p className="text-xs text-[var(--color-muted)]">This client has no approved creative yet. <Link href="/marketing/library" className={LINK}>Open the creative library</Link>.</p> : null}
                <div><button type="submit" className={BUTTON_PRIMARY}>Add ad</button></div>
              </form>
            </details>
          ) : null}
        </div>
      </Panel>

      <Panel id="figures" title="Figures" note={`${fmtDate(period.from)} to ${fmtDate(period.to)}`}>
        <div className="flex flex-col gap-4">
          <PeriodForm period={period} />
          <p className="text-xs leading-5 text-[var(--color-muted)]">
            Delivery figures are by event date. Outcome figures are by enquiry cohort: enquiries created in this period that carry this campaign&apos;s or its ads&apos; Meta id, whatever happened to them since. An enquiry without a matching id is not counted here; see the client&apos;s <Link href={`/marketing/performance?client=${client.code}&range=${period.key}${period.key === 'custom' ? `&from=${period.from}&to=${period.to}` : ''}`} className={LINK}>unattributed enquiries</Link>.
          </p>
          {maturityNote(period.to, today) ? <Caveat>{maturityNote(period.to, today)}</Caveat> : null}
          {!performance.hasCrm ? <Caveat>{performance.crm === 'not_linked' ? 'No CRM is linked to this client, so outcomes are not available. They are shown as "—", not as zero.' : 'The CRM counts could not be read just now, so outcomes are not available.'}</Caveat> : null}
          {line && line.rows.length ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--color-muted)]">Delivery data: {line.sources.map((s) => <SourceTag key={s} source={s} />)}</div>
              <dl className={GRID4}>
                <Figure label="Spend" value={money(line.delivery.spend)} />
                <Figure label="Impressions" value={fmtCount(line.delivery.impressions)} />
                <Figure label="CTR" value={fmtRate(line.metrics.ctr)} note={DEFINITIONS.ctr.of} />
                <Figure label="CPC" value={money(line.metrics.cpc)} note={DEFINITIONS.cpc.of} />
                <Figure label="Enquiries (matched)" value={fmtCount(line.metrics.leads)} note="CRM enquiries carrying this campaign's ids" />
                <Figure label={DEFINITIONS.cpl.label} value={money(line.metrics.cpl)} note={DEFINITIONS.cpl.of} />
                <Figure label={DEFINITIONS.qualification_rate.label} value={fmtRate(line.metrics.qualification_rate)} note={DEFINITIONS.qualification_rate.of} />
                <Figure label={DEFINITIONS.cpql.label} value={money(line.metrics.cpql)} note={DEFINITIONS.cpql.of} />
                <Figure label="Booked" value={fmtCount(line.metrics.booked)} />
                <Figure label={DEFINITIONS.cpb.label} value={money(line.metrics.cpb)} note={DEFINITIONS.cpb.of} />
                <Figure label="Attended" value={fmtCount(line.metrics.attended)} />
                <Figure label="Accepted treatment" value={fmtCount(line.metrics.won)} />
              </dl>
              <FiguresTable lines={adLines.filter((l) => l.hasData)} money={money} />
              <Suggestions items={recommend(line.delivery, line.outcomes, thresholds)} scope="this campaign" />
            </>
          ) : (
            <Empty action={<Link href={`/marketing/campaigns/import?client=${client.code}`} className={BUTTON}>Import a performance export</Link>}>
              No delivery figures are on file for this campaign in this period. Import an export from Ads Manager, or enter a day&apos;s figures by hand under an ad above.
            </Empty>
          )}
        </div>
      </Panel>
    </>
  )
}

/** Text inputs over two shared lists (rendered once, below the ads): a select of every hook per ad would be most of the page. */
function ConceptFields({ concept, hook }: { concept?: string; hook?: string }) {
  return (
    <>
      <Field label="Concept code" hint="Start typing a code or a title. Used when the ad has no creative, or its creative was recorded without a concept; a creative made from a brief brings its own.">
        <input name="concept_code" list="concept-codes" defaultValue={concept ?? ''} placeholder="Unclassified" autoComplete="off" className={INPUT} />
      </Field>
      <Field label="Hook code" hint="Optional. Choosing a hook also sets its concept.">
        <input name="hook_code" list="hook-codes" defaultValue={hook ?? ''} placeholder="No hook" autoComplete="off" className={INPUT} />
      </Field>
    </>
  )
}

function AdRow(p: {
  line: AdLine; back: string; canWrite: boolean; money: (v: number | null | undefined) => string; today: string
  concept?: Concept; angle?: Angle; hook?: Hook; asset?: Asset; confirmedBy: string | null
  selectable: Asset[]
  suggestions: ReturnType<typeof recommend>; hasCrm: boolean
}) {
  const { line, back, money } = p
  const ad: Ad = line.ad
  return (
    <li id={`ad-${ad.id}`} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="break-all text-sm font-medium">{ad.name}</span>
        <Tag tone={PUBLICATION_TONE[ad.publication_status]} title="Publication status">{labelOf(PUBLICATION, ad.publication_status)}</Tag>
        <Tag tone={DELIVERY_TONE[ad.delivery_status]} title="Delivery status">Delivery: {labelOf(DELIVERY, ad.delivery_status).toLowerCase()}</Tag>
        <SourceTag source={ad.status_source} />
        {!ad.concept_id ? <Tag tone="wait">Unclassified — assign a concept</Tag> : null}
      </div>
      <p className="text-xs leading-5 text-[var(--color-muted)]">
        {p.concept ? <>{p.angle ? <><Link href={hrefFor('angle', p.angle.id, p.angle.code)} className={LINK}>{p.angle.code}</Link> {p.angle.title} › </> : ''}<Link href={hrefFor('concept', p.concept.id, p.concept.code)} className={LINK}>{p.concept.code}</Link> {p.concept.title}{p.hook ? ` › ${p.hook.short_code} “${p.hook.text.slice(0, 80)}”` : ''} · </> : null}
        {/* The version the ad was given, stamped by the database: not the asset's current one, which can move on. */}
        {p.asset ? <><Link href={`/marketing/library/${p.asset.id}`} className={LINK}>{p.asset.code ?? p.asset.title}</Link>{ad.asset_version ? <span title={ad.asset_sha256 ?? undefined}> (creative version v{ad.asset_version})</span> : null} · </> : null}
        Meta ad id {ad.external_id ? <span className={CODE}>{ad.external_id}</span> : 'not recorded (no CRM outcomes can be matched)'}
        {ad.adset_name ? ` · ad set ${ad.adset_name}` : ''}
        {' · '}first delivery {fmtDate(ad.first_delivery_on)} · last delivery {fmtDate(ad.last_delivery_on)}
        {' · '}{ad.status_confirmed_at ? `status confirmed ${fmtWhen(ad.status_confirmed_at)}${p.confirmedBy ? ` by ${p.confirmedBy}` : ''}` : 'status not confirmed by a person'}
      </p>
      {line.rows.length ? (
        <p className="text-xs tabular-nums">
          In period: {money(line.delivery.spend)} · {fmtCount(line.delivery.impressions)} impressions · {fmtCount(line.delivery.clicks)} clicks
          {line.outcomes ? ` · ${line.outcomes.leads} enquiries · ${line.outcomes.qualified} qualified · ${line.outcomes.booked} booked` : p.hasCrm ? '' : ' · outcomes not available'}
        </p>
      ) : null}
      <Suggestions items={p.suggestions} scope="this ad" />

      {p.canWrite ? (
        <details className="rounded border border-[var(--color-line)]">
          <summary className="cursor-pointer px-3 py-1.5 text-xs">Status, classification and figures</summary>
          <div className="flex flex-col gap-4 border-t border-[var(--color-line)] p-3">
            <form action={confirmAdStatus} className="flex flex-col gap-2">
              <input type="hidden" name="id" value={ad.id} />
              <input type="hidden" name="back" value={back} />
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Publication status">
                  <select name="publication_status" defaultValue={ad.publication_status} className={INPUT}>
                    {PUBLICATION.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </Field>
                <Field label="Delivery status">
                  <select name="delivery_status" defaultValue={ad.delivery_status} className={INPUT}>
                    {DELIVERY.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </Field>
                <button type="submit" className={BUTTON}>Confirm status</button>
              </div>
              <p className="text-[11px] leading-4 text-[var(--color-muted)]">
                Published is not delivering. Publication is whether the ad exists and is switched on in Ads Manager; delivery is whether people are actually being shown it. Confirming stamps your name and the time, and an import will not overwrite a delivery status a person confirmed.
              </p>
            </form>

            <form action={classifyAd} className="flex flex-col gap-2">
              <input type="hidden" name="id" value={ad.id} />
              <input type="hidden" name="back" value={back} />
              <div className={GRID2}>
                <Field label="Ad name"><input name="name" defaultValue={ad.name} className={INPUT} maxLength={200} /></Field>
                <Field label="Creative" hint="Approved creatives only.">
                  <select name="asset_id" defaultValue={ad.asset_id && p.selectable.some((a) => a.id === ad.asset_id) ? ad.asset_id : ''} className={INPUT}>
                    <option value="">No creative (use the concept below)</option>
                    {p.selectable.map((a) => <option key={a.id} value={a.id}>{a.code ?? a.title}</option>)}
                  </select>
                </Field>
                <ConceptFields concept={p.concept?.code} hook={p.concept && p.hook ? `${p.concept.code}-${p.hook.short_code}` : undefined} />
                <Field label="Meta ad id"><input name="external_id" defaultValue={ad.external_id ?? ''} className={INPUT} /></Field>
                <Field label="Ad set name"><input name="adset_name" defaultValue={ad.adset_name ?? ''} className={INPUT} /></Field>
                <Field label="Meta ad set id"><input name="adset_external_id" defaultValue={ad.adset_external_id ?? ''} className={INPUT} /></Field>
              </div>
              <div><button type="submit" className={BUTTON}>Save classification</button></div>
            </form>

            <form action={saveDayFigures} className="flex flex-col gap-2">
              <input type="hidden" name="ad_id" value={ad.id} />
              <input type="hidden" name="back" value={back} />
              <p className="text-xs font-medium text-[var(--color-muted)]">Enter one day&apos;s figures by hand</p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
                <Field label="Day"><input name="day" type="date" required max={p.today} className={INPUT} /></Field>
                <Field label="Spend"><input name="spend" inputMode="decimal" required className={INPUT} /></Field>
                <Field label="Impressions"><input name="impressions" inputMode="numeric" required className={INPUT} /></Field>
                <Field label="Clicks"><input name="clicks" inputMode="numeric" className={INPUT} /></Field>
                <Field label="Reach"><input name="reach" inputMode="numeric" className={INPUT} /></Field>
                <Field label="Landing views"><input name="landing_views" inputMode="numeric" className={INPUT} /></Field>
                <Field label="Platform leads"><input name="platform_leads" inputMode="numeric" className={INPUT} /></Field>
              </div>
              <p className="text-[11px] leading-4 text-[var(--color-muted)]">Saved as &ldquo;entered by hand&rdquo;. Entering a day that already has figures replaces them, whatever their source. Platform leads are what Meta counted; enquiries come from the CRM.</p>
              <div><button type="submit" className={BUTTON}>Save figures</button></div>
            </form>

            <form action={removeAd}>
              <input type="hidden" name="id" value={ad.id} />
              <input type="hidden" name="back" value={back.split('#')[0] + '#ads'} />
              <button type="submit" className={BUTTON_DANGER}>Remove ad</button>
              <span className="ml-2 text-[11px] text-[var(--color-muted)]">Refused when the ad has figures on file.</span>
            </form>
          </div>
        </details>
      ) : null}
    </li>
  )
}

function FiguresTable({ lines, money }: { lines: AdLine[]; money: (v: number | null | undefined) => string }) {
  if (!lines.length) return null
  return (
    <div className={TABLE_WRAP}>
      <table className={TABLE}>
        <thead>
          <tr>
            <th className={TH}>Ad</th><th className={TH}>Source</th><th className={TH}>Spend</th><th className={TH}>Impr.</th><th className={TH}>CTR</th>
            <th className={TH}>Enquiries</th><th className={TH}>Qualified</th><th className={TH}>Booked</th><th className={TH}>Attended</th><th className={TH}>Accepted</th>
            <th className={TH}>Cost / qualified</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.ad.id}>
              <td className={TD}><a href={`#ad-${l.ad.id}`} className={`${LINK} break-all`}>{l.ad.name}</a></td>
              <td className={TD}><span className="flex flex-wrap gap-1">{l.sources.length ? l.sources.map((s) => <SourceTag key={s} source={s} />) : <SourceTag source="missing" />}</span></td>
              <td className={`${TD} tabular-nums`}>{money(l.delivery.spend)}</td>
              <td className={`${TD} tabular-nums`}>{fmtCount(l.delivery.impressions)}</td>
              <td className={`${TD} tabular-nums`}>{fmtRate(l.metrics.ctr)}</td>
              <td className={`${TD} tabular-nums`}>{l.ad.external_id ? fmtCount(l.metrics.leads) : '—'}</td>
              <td className={`${TD} tabular-nums`}>{l.ad.external_id ? fmtCount(l.outcomes?.qualified) : '—'}</td>
              <td className={`${TD} tabular-nums`}>{l.ad.external_id ? fmtCount(l.metrics.booked) : '—'}</td>
              <td className={`${TD} tabular-nums`}>{l.ad.external_id ? fmtCount(l.metrics.attended) : '—'}</td>
              <td className={`${TD} tabular-nums`}>{l.ad.external_id ? fmtCount(l.metrics.won) : '—'}</td>
              <td className={`${TD} tabular-nums`}>{l.ad.external_id ? money(l.metrics.cpql) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Suggestions({ items, scope }: { items: ReturnType<typeof recommend>; scope: string }) {
  if (!items.length) return null
  return (
    <details className="rounded border border-[var(--color-line)]">
      <summary className="cursor-pointer px-3 py-1.5 text-xs">Suggestions for {scope} ({items.length}) — recommendations, not actions</summary>
      <ul className="flex flex-col divide-y divide-[var(--color-line)] border-t border-[var(--color-line)]">
        {items.map((r) => (
          <li key={r.title} className="flex flex-col gap-1 p-3 text-xs leading-5">
            <p className="text-sm font-medium">{r.title} <Tag>confidence {r.confidence}</Tag> <Tag>impact {r.impact}</Tag></p>
            <p><span className="text-[var(--color-muted)]">Evidence:</span> {r.evidence}</p>
            <p><span className="text-[var(--color-muted)]">Reasoning:</span> {r.reasoning}</p>
            <p><span className="text-[var(--color-muted)]">Suggested action:</span> {r.action}</p>
            <p><span className="text-[var(--color-muted)]">Risk:</span> {r.risk}</p>
          </li>
        ))}
        <li className="p-3 text-[11px] leading-4 text-[var(--color-muted)]">Rules over the figures above, using the thresholds in Settings. Nothing is changed unless a person changes it.</li>
      </ul>
    </details>
  )
}
