import Link from 'next/link'
import type { ReactNode } from 'react'
import { BUTTON, Caveat, CODE, Empty, Field, Figure, GRID4, INPUT, LINK, Notice, PageHeader, Panel, SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TH, Tabs, Tag, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { dataWarnings, groupLines, loadClientPerformance, makeLine, resolvePeriod, type AdLine, type ClientPerformance, type Line, type Period } from '@/lib/marketing/funnel'
import { DEFINITIONS, bottleneck, div, fmtCount, fmtMoney, fmtRate, maturityNote, type Outcomes } from '@/lib/marketing/metrics'
import { getSettings, list } from '@/lib/marketing/service'
import { FORMATS, type Angle, type Asset, type Client, type ClientTreatment, type Concept, type Hook, type Treatment } from '@/lib/marketing/types'
import { PerformanceCharts } from './charts-panel'
import { PeriodForm } from './period-form'

export const dynamic = 'force-dynamic'

type Db = Awaited<ReturnType<typeof requireMarketing>>['db']
type Money = (v: number | null | undefined) => string

/** Below this many enquiries a cross-client rate is one or two people's decisions, so it is not shown. */
const MIN_ENQUIRIES = 10

const TAB_LIST: [string, string][] = [['overview', 'Overview'], ['breakdown', 'By angle, concept, hook, format'], ['compare', 'Across clients (internal)']]

/**
 * Performance intelligence: what was spent and shown, and what became of the
 * enquiries, for one client and one window.
 *
 * Two kinds of date meet on this page and it says so at the top: delivery is
 * counted on the day it happened, outcomes are counted for the enquiries that
 * arrived in the window however much later they were decided. Every rate
 * carries its denominator. Nothing here is about a person: the CRM is read
 * through one function that returns counts.
 */
export default async function PerformancePage({ searchParams }: {
  searchParams: Promise<{ client?: string; range?: string; from?: string; to?: string; tab?: string; treatment?: string; error?: string; ok?: string }>
}) {
  const q = await searchParams
  const { db } = await requireMarketing()
  const today = new Date().toISOString().slice(0, 10)
  const period = resolvePeriod(q, today)
  const tab = TAB_LIST.some(([key]) => key === q.tab) ? q.tab! : 'overview'

  const clients = await list<Client>(db.from('mkt_clients').select('*').neq('status', 'archived').order('name'), 'clients')
  const client = clients.find((c) => c.code === q.client) ?? null
  const periodQuery = `range=${period.key}${period.key === 'custom' ? `&from=${period.from}&to=${period.to}` : ''}`
  const base = `/marketing/performance?${client ? `client=${client.code}&` : ''}${periodQuery}${q.treatment ? `&treatment=${encodeURIComponent(q.treatment)}` : ''}`

  return (
    <>
      <PageHeader
        title="Performance"
        lead="Delivery from the ad platform and outcomes from the CRM, side by side, with what each figure is a share of."
        crumbs={[['Marketing OS', '/marketing']]}
        actions={
          <>
            <Link href={`/marketing/campaigns/import${client ? `?client=${client.code}` : ''}`} className={BUTTON}>Import performance</Link>
            {/* The same client and period as the page. By client is aggregates only, one row per clinic. */}
            <details className="relative">
              <summary className={`${BUTTON} cursor-pointer list-none`}>Export CSV</summary>
              <ul className="absolute right-0 z-10 mt-1 w-56 rounded border border-[var(--color-line)] bg-[var(--color-panel)] py-1 text-sm shadow-sm">
                {client ? (['campaign', 'ad', 'day'] as const).map((level) => (
                  <li key={level}><a href={`/marketing/performance/export?client=${client.code}&${periodQuery}&level=${level}`} className="block px-3 py-1.5 hover:bg-[var(--color-page)]">{level === 'campaign' ? 'By campaign' : level === 'ad' ? 'By ad' : 'By day (delivery only)'}</a></li>
                )) : <li className="px-3 py-1.5 text-xs text-[var(--color-muted)]">Choose a client for campaign, ad and day files.</li>}
                <li><a href={`/marketing/performance/export?${periodQuery}&level=client`} className="block px-3 py-1.5 hover:bg-[var(--color-page)]">Summary by client (aggregates)</a></li>
              </ul>
            </details>
          </>
        }
      />
      <Notice error={q.error} ok={q.ok} />

      <PeriodForm period={period} hidden={{ tab: tab === 'overview' ? undefined : tab, treatment: q.treatment }}>
        <Field label="Client">
          <select name="client" defaultValue={client?.code ?? ''} className={INPUT}>
            <option value="">Choose a client</option>
            {clients.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
          </select>
        </Field>
      </PeriodForm>

      <Tabs tabs={TAB_LIST} active={tab} base={base} />

      {tab === 'compare' ? (
        <Compare db={db} clients={clients} period={period} treatmentCode={q.treatment} hidden={{ client: client?.code, range: period.key, from: period.key === 'custom' ? period.from : undefined, to: period.key === 'custom' ? period.to : undefined }} today={today} />
      ) : !client ? (
        <Empty>{clients.length ? 'Choose a client to see its figures. Figures are never added together across clients on this tab.' : 'There are no clients yet.'}</Empty>
      ) : (
        <ClientView db={db} client={client} period={period} today={today} tab={tab} />
      )}
    </>
  )
}

async function ClientView({ db, client, period, today, tab }: { db: Db; client: Client; period: Period; today: string; tab: string }) {
  const [p, settings] = await Promise.all([loadClientPerformance(db, client, period.from, period.to), getSettings(db)])
  const money: Money = (v) => fmtMoney(v, client.currency)
  const warnings = dataWarnings(p)
  const maturity = maturityNote(period.to, today)

  const intro = (
    <div className="flex flex-col gap-2">
      <p className="text-sm leading-6">
        <strong className="font-medium">{client.name}, {fmtDate(period.from)} to {fmtDate(period.to)}.</strong>{' '}
        Delivery figures are by event date. Outcome figures are by enquiry cohort: enquiries created in this period, whatever happened to them since.
      </p>
      {maturity ? <Caveat>{maturity}</Caveat> : null}
      {warnings.map((w) => <Caveat key={w}>{w}</Caveat>)}
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--color-muted)]">
        Delivery data:
        {p.sources.length ? p.sources.map((s) => <span key={s} className="flex items-center gap-1"><SourceTag source={s} /> {p.sourceCounts[s]} rows</span>) : <SourceTag source="missing" />}
        {p.latestDay ? <span>· latest day on file {fmtDate(p.latestDay)}</span> : null}
        <span>· outcomes: {p.hasCrm ? 'counted from the linked CRM' : 'not available'}</span>
      </div>
    </div>
  )

  if (tab === 'breakdown') return <>{intro}<Breakdown db={db} p={p} money={money} /></>

  const m = p.metrics
  const neck = bottleneck(m, settings.thresholds ?? {})
  const of = (key: string) => DEFINITIONS[key]?.of
  const crmCurrency = p.outcomes?.currency ?? client.currency
  const withData = p.campaigns.filter((c) => c.hasData)
  const adsWithData = p.ads.filter((a) => a.hasData)
  const campaignName = new Map(p.campaigns.map((c) => [c.campaign.id, c.campaign.name]))
  const conceptIds = [...new Set(adsWithData.map((a) => a.ad.concept_id).filter((x): x is string => Boolean(x)))]
  const angleIds = [...new Set(adsWithData.map((a) => a.ad.angle_id).filter((x): x is string => Boolean(x)))]
  const [concepts, angles] = await Promise.all([
    conceptIds.length ? list<Pick<Concept, 'id' | 'code'>>(db.from('mkt_concepts').select('id, code').in('id', conceptIds.slice(0, 200)), 'concepts') : [],
    angleIds.length ? list<Pick<Angle, 'id' | 'code'>>(db.from('mkt_angles').select('id, code').in('id', angleIds.slice(0, 200)), 'angles') : [],
  ])
  const codeOf = new Map([...concepts, ...angles].map((x) => [x.id, x.code]))

  return (
    <>
      {intro}

      {neck ? (
        <Panel title="Current bottleneck" note="The first stage that falls below the floor set in Settings. A pointer to where to look, not a verdict.">
          <p className="text-sm leading-6"><Tag tone="wait">{neck.stage}</Tag> {neck.text}</p>
        </Panel>
      ) : null}

      <Panel title="Delivery" note="As the ad platform reported it, for the days in the period.">
        <dl className={GRID4}>
          <Figure label="Ad spend" value={money(m.spend)} note="advertising only; agency fees are not in this figure" />
          <Figure label="Impressions" value={fmtCount(m.impressions)} />
          <Figure label="Clicks" value={fmtCount(m.clicks)} />
          <Figure label={DEFINITIONS.cpm.label} value={money(m.cpm)} note={of('cpm')} />
          <Figure label={DEFINITIONS.ctr.label} value={fmtRate(m.ctr)} note={of('ctr')} />
          <Figure label={DEFINITIONS.cpc.label} value={money(m.cpc)} note={of('cpc')} />
          <Figure label={DEFINITIONS.lp_conversion.label} value={fmtRate(m.lp_conversion)} note={`${of('lp_conversion')}${p.delivery.landingViews === null ? '; views not reported' : ` (${fmtCount(p.delivery.landingViews)} views)`}`} />
          <Figure label="Leads as the platform counts them" value={fmtCount(p.delivery.platformLeads)} note="Meta's own count; not used for any rate here" />
        </dl>
      </Panel>

      <Panel title="Enquiries and what became of them" note={p.hasCrm ? 'Every enquiry in the CRM created in the period, with or without a campaign identifier. Test enquiries are left out.' : 'Not available without a linked CRM.'}>
        <dl className={GRID4}>
          <Figure label="Enquiries" value={fmtCount(m.leads)} note={p.attributed && p.outcomes ? `${p.attributed.leads} matched to a known campaign or ad` : undefined} />
          <Figure label={DEFINITIONS.cpl.label} value={money(m.cpl)} note={`${of('cpl')}; all enquiries, matched or not`} />
          <Figure label={DEFINITIONS.contact_rate.label} value={fmtRate(m.contact_rate)} note={`${of('contact_rate')} (${fmtCount(p.outcomes?.contacted)})`} />
          <Figure label={DEFINITIONS.qualification_rate.label} value={fmtRate(m.qualification_rate)} note={`${of('qualification_rate')} (${fmtCount(p.outcomes?.qualified)})`} />
          <Figure label={DEFINITIONS.cpql.label} value={money(m.cpql)} note={of('cpql')} />
          <Figure label="Bookings" value={fmtCount(m.booked)} note="consultations booked" />
          <Figure label={DEFINITIONS.booking_rate.label} value={fmtRate(m.booking_rate)} note={of('booking_rate')} />
          <Figure label={DEFINITIONS.cpb.label} value={money(m.cpb)} note={of('cpb')} />
          <Figure label="Attended" value={fmtCount(m.attended)} note="consultations attended" />
          <Figure label={DEFINITIONS.attendance_rate.label} value={fmtRate(m.attendance_rate)} note={of('attendance_rate')} />
          <Figure label={DEFINITIONS.cpa.label} value={money(m.cpa)} note={of('cpa')} />
          <Figure label="Accepted treatments" value={fmtCount(m.won)} note="enquiries that reached 'won'" />
          <Figure label={DEFINITIONS.acceptance_rate.label} value={fmtRate(m.acceptance_rate)} note={of('acceptance_rate')} />
          <Figure label={DEFINITIONS.cps_ads.label} value={money(m.cps_ads)} note={of('cps_ads')} />
          <Figure
            label={`${DEFINITIONS.cps_total.label}${p.fees && !client.commercial_confirmed ? ' (unconfirmed terms)' : ''}`}
            value={p.fees ? money(m.cps_total) : '—'}
            note={p.fees
              ? `ad spend + retainer pro-rated to the period (${money(p.fees.retainer)}) + ${money(p.fees.feePerBooking)} per booking; total ${money(m.total_cost)}${client.commercial_confirmed ? '' : '. The commercial terms on file have not been confirmed by a person.'}`
              : 'no commercial terms are on file for this client, so this is not shown rather than shown equal to ad spend'}
          />
          <Figure label={DEFINITIONS.contracted.label} value={p.hasCrm ? fmtMoney(m.contracted, crmCurrency) : '—'} note={`${p.outcomes?.salesCount ?? 0} sale(s) recorded. Contracted, not collected: collected revenue is not tracked.`} />
        </dl>
      </Panel>

      <PerformanceCharts db={db} p={p} settings={settings} />

      <Panel title="By campaign" note="Outcomes here are enquiries matched by exact Meta id only. They will not add up to the totals above when some enquiries are unattributed.">
        {withData.length ? (
          <LineTable
            money={money}
            rows={withData.map((c) => ({
              key: c.campaign.id, line: c,
              label: <><Link href={`/marketing/campaigns/${c.campaign.id}`} className={`${LINK} break-all`}>{c.campaign.name}</Link> <StatusTag status={c.campaign.status} />{c.campaign.external_id ? null : <span className="block text-xs text-amber-800">No Meta campaign id on file</span>}</>,
            }))}
          />
        ) : <Empty>No campaign has delivery or matched enquiries in this period.</Empty>}
      </Panel>

      <Panel title="By ad">
        {adsWithData.length ? (
          <LineTable
            money={money}
            rows={adsWithData.map((a) => ({
              key: a.ad.id, line: a, noOutcomes: !a.ad.external_id,
              label: (
                <>
                  <Link href={`/marketing/campaigns/${a.ad.campaign_id}#ad-${a.ad.id}`} className={`${LINK} break-all`}>{a.ad.name}</Link>
                  <span className="block text-xs text-[var(--color-muted)]">
                    {a.ad.concept_id ? <span className={CODE}>{codeOf.get(a.ad.concept_id) ?? 'concept'}</span> : <span className="text-amber-800">Unclassified</span>}
                    {a.ad.angle_id && codeOf.get(a.ad.angle_id) ? <> · angle <span className={CODE}>{codeOf.get(a.ad.angle_id)}</span></> : null}
                    {' · '}{(campaignName.get(a.ad.campaign_id) ?? '').slice(0, 50)}
                    {a.ad.external_id ? '' : ' · no Meta ad id, so no outcomes'}
                  </span>
                </>
              ),
            }))}
          />
        ) : <Empty>No ad has delivery or matched enquiries in this period.</Empty>}
      </Panel>

      <Panel id="unattributed" title="Unattributed enquiries" note="Enquiries that could not be matched to a campaign or ad by an exact identifier. They are counted in the totals and are not assigned to any campaign.">
        {p.unattributed ? (
          <div className="flex flex-col gap-3">
            <OutcomeTable rows={[
              ['No campaign or ad identifier at all', p.unattributed.noIdentifier],
              [`Identifier present, matching no known ad or campaign (${p.unattributed.unknownRefs} distinct)`, p.unattributed.unknownIdentifier],
              ['All unattributed', p.unattributed.total],
            ]} />
            <ul className="list-disc pl-5 text-xs leading-5 text-[var(--color-muted)]">
              <li>No identifier: the enquiry did not come through a tagged ad link, or the landing page did not pass the campaign and ad ids on. Organic and direct enquiries are here too.</li>
              <li>Unknown identifier: usually an ad or campaign that exists in Ads Manager and not here. Import a performance export that includes the Ad ID and Campaign ID columns, or record the ids on the ads.</li>
            </ul>
          </div>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">Not available: {p.crm === 'not_linked' ? 'no CRM is linked to this client.' : 'the CRM counts could not be read.'}</p>
        )}
      </Panel>
    </>
  )
}

function LineTable({ rows, money, first = 'Name' }: { rows: { key: string; label: ReactNode; line: Line; noOutcomes?: boolean }[]; money: Money; first?: string }) {
  return (
    <div className={TABLE_WRAP}>
      <table className={TABLE}>
        <thead>
          <tr>
            <th className={TH}>{first}</th><th className={TH}>Source</th><th className={TH}>Spend</th><th className={TH}>Impr.</th><th className={TH} title={DEFINITIONS.ctr.of}>CTR</th>
            <th className={TH}>Enquiries</th><th className={TH} title={DEFINITIONS.cpl.of}>Cost / enquiry</th><th className={TH} title={DEFINITIONS.qualification_rate.of}>Qualified (of enquiries)</th>
            <th className={TH} title={DEFINITIONS.cpql.of}>Cost / qualified</th><th className={TH}>Booked</th><th className={TH}>Attended</th><th className={TH}>Accepted</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, line, noOutcomes }) => {
            const o = noOutcomes ? null : line.outcomes
            const m = line.metrics
            return (
              <tr key={key}>
                <td className={`${TD} min-w-48`}>{label}</td>
                <td className={TD}><span className="flex flex-wrap gap-1">{line.sources.length ? line.sources.map((s) => <SourceTag key={s} source={s} />) : <SourceTag source="missing" />}</span></td>
                <td className={`${TD} tabular-nums`}>{money(line.delivery.spend)}</td>
                <td className={`${TD} tabular-nums`}>{fmtCount(line.delivery.impressions)}</td>
                <td className={`${TD} tabular-nums`}>{fmtRate(m.ctr)}</td>
                <td className={`${TD} tabular-nums`}>{fmtCount(o?.leads)}</td>
                <td className={`${TD} tabular-nums`}>{o ? money(m.cpl) : '—'}</td>
                <td className={`${TD} whitespace-nowrap tabular-nums`}>{o ? `${o.qualified} (${fmtRate(m.qualification_rate)})` : '—'}</td>
                <td className={`${TD} tabular-nums`}>{o ? money(m.cpql) : '—'}</td>
                <td className={`${TD} tabular-nums`}>{fmtCount(o?.booked)}</td>
                <td className={`${TD} tabular-nums`}>{fmtCount(o?.attended)}</td>
                <td className={`${TD} tabular-nums`}>{fmtCount(o?.won)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function OutcomeTable({ rows }: { rows: [string, Outcomes][] }) {
  return (
    <div className={TABLE_WRAP}>
      <table className={TABLE}>
        <thead><tr><th className={TH}>Group</th><th className={TH}>Enquiries</th><th className={TH}>Contacted</th><th className={TH}>Qualified</th><th className={TH}>Booked</th><th className={TH}>Attended</th><th className={TH}>Accepted</th></tr></thead>
        <tbody>
          {rows.map(([label, o]) => (
            <tr key={label}>
              <td className={TD}>{label}</td>
              {[o.leads, o.contacted, o.qualified, o.booked, o.attended, o.won].map((n, i) => <td key={i} className={`${TD} tabular-nums`}>{n}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

async function Breakdown({ db, p, money }: { db: Db; p: ClientPerformance; money: Money }) {
  const lines = p.ads.filter((a) => a.hasData)
  if (!lines.length) return <Empty>No ad has delivery or matched enquiries in this period, so there is nothing to break down.</Empty>
  const ids = (key: 'angle_id' | 'concept_id' | 'hook_id' | 'asset_id') => [...new Set(lines.map((l) => l.ad[key]).filter((x): x is string => Boolean(x)))].slice(0, 300)
  const [angles, concepts, hooks, assets] = await Promise.all([
    ids('angle_id').length ? list<Pick<Angle, 'id' | 'code' | 'title'>>(db.from('mkt_angles').select('id, code, title').in('id', ids('angle_id')), 'angles') : [],
    ids('concept_id').length ? list<Pick<Concept, 'id' | 'code' | 'title'>>(db.from('mkt_concepts').select('id, code, title').in('id', ids('concept_id')), 'concepts') : [],
    ids('hook_id').length ? list<Pick<Hook, 'id' | 'short_code' | 'text' | 'concept_id'>>(db.from('mkt_hooks').select('id, short_code, text, concept_id').in('id', ids('hook_id')), 'hooks') : [],
    ids('asset_id').length ? list<Pick<Asset, 'id' | 'format'>>(db.from('mkt_assets').select('id, format').in('id', ids('asset_id')), 'assets') : [],
  ])
  const conceptCode = new Map(concepts.map((c) => [c.id, c.code]))
  const formatOf = new Map(assets.map((a) => [a.id, a.format]))
  const sections: { title: string; note: string; keyOf: (l: AdLine) => string | null; label: (key: string) => ReactNode; loose: string }[] = [
    { title: 'By angle', note: 'The strategic reason a patient may engage.', keyOf: (l) => l.ad.angle_id, loose: 'Ads with no angle',
      label: (key) => { const a = angles.find((x) => x.id === key); return a ? <><span className={CODE}>{a.code}</span> {a.title}</> : 'Angle no longer on file' } },
    { title: 'By concept', note: 'One creative idea expressing an angle.', keyOf: (l) => l.ad.concept_id, loose: 'Unclassified ads',
      label: (key) => { const c = concepts.find((x) => x.id === key); return c ? <><span className={CODE}>{c.code}</span> {c.title}</> : 'Concept no longer on file' } },
    { title: 'By hook', note: 'The opening message of a concept.', keyOf: (l) => l.ad.hook_id, loose: 'Ads with no hook recorded',
      label: (key) => { const h = hooks.find((x) => x.id === key); return h ? <><span className={CODE}>{conceptCode.get(h.concept_id) ?? ''}-{h.short_code}</span> {h.text.slice(0, 90)}</> : 'Hook no longer on file' } },
    { title: 'By format', note: "From the format of each ad's creative.", keyOf: (l) => (l.ad.asset_id ? formatOf.get(l.ad.asset_id) ?? null : null), loose: 'Ads with no creative, or a creative with no format',
      label: (key) => FORMATS[key]?.label ?? key },
  ]
  return (
    <>
      <Caveat>
        These tables describe what was delivered and what followed. Inside one ad set the platform chooses which ad each person sees, so a difference between two angles or concepts here is an observation, not a measured effect. Outcomes are counted only for ads with a Meta id on file.
      </Caveat>
      {sections.map((s) => {
        const { groups, unclassified } = groupLines(lines, s.keyOf)
        const rows = [...groups].sort((a, b) => b[1].delivery.spend - a[1].delivery.spend).map(([key, line]) => ({ key, line, label: <>{s.label(key)}<span className="block text-xs text-[var(--color-muted)]">{line.members.length} ad{line.members.length === 1 ? '' : 's'}</span></> }))
        if (unclassified) rows.push({ key: 'loose', line: unclassified, label: <><span className="text-amber-800">{s.loose}</span><span className="block text-xs text-[var(--color-muted)]">{unclassified.members.length} ad{unclassified.members.length === 1 ? '' : 's'}</span></> })
        return <Panel key={s.title} title={s.title} note={s.note}><LineTable rows={rows} money={money} first={s.title.replace('By ', '').replace(/^./, (c) => c.toUpperCase())} /></Panel>
      })}
    </>
  )
}

async function Compare({ db, clients, period, treatmentCode, hidden, today }: { db: Db; clients: Client[]; period: Period; treatmentCode?: string; hidden: Record<string, string | undefined>; today: string }) {
  const treatments = await list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false).order('sort'), 'treatments')
  const treatment = treatments.find((t) => t.code === treatmentCode) ?? null
  const picker = (
    <form method="get" className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="tab" value="compare" />
      {Object.entries(hidden).map(([name, value]) => (value ? <input key={name} type="hidden" name={name} value={value} /> : null))}
      <Field label="Treatment">
        <select name="treatment" required defaultValue={treatment?.code ?? ''} className={INPUT}>
          <option value="" disabled>Choose a treatment</option>
          {treatments.map((t) => <option key={t.id} value={t.code}>{t.name}</option>)}
        </select>
      </Field>
      <button type="submit" className={BUTTON}>Compare</button>
    </form>
  )
  const caveat = (
    <Caveat>
      Internal view. Clinics differ in market, budget, offer, follow-up and in how completely their enquiries are attributed, so the same angle will produce different numbers in different clinics for reasons that have nothing to do with the angle. These are not benchmarks and must not be presented to a client as one. Only aggregate counts and rates are shown, never anything about a patient; a rate with fewer than {MIN_ENQUIRIES} enquiries behind it is withheld.
    </Caveat>
  )
  if (!treatment) return <>{caveat}{picker}<Empty>Choose a treatment to see its angles and concepts across the clients that run it.</Empty></>

  const cts = await list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('treatment_id', treatment.id).neq('status', 'archived'), 'client treatments')
  const playbookIds = [...new Set(cts.map((c) => c.playbook_id).filter((x): x is string => Boolean(x)))]
  const involved = clients.filter((c) => cts.some((ct) => ct.client_id === c.id))
  if (!involved.length || !playbookIds.length) return <>{caveat}{picker}<Empty>No active client runs {treatment.name} from a playbook yet.</Empty></>

  const [angles, concepts, performances] = await Promise.all([
    list<Pick<Angle, 'id' | 'code' | 'title'>>(db.from('mkt_angles').select('id, code, title').in('playbook_id', playbookIds).limit(1000), 'angles'),
    list<Pick<Concept, 'id' | 'code' | 'title' | 'client_id'>>(db.from('mkt_concepts').select('id, code, title, client_id').in('playbook_id', playbookIds).limit(2000), 'concepts'),
    Promise.all(involved.map((c) => loadClientPerformance(db, c, period.from, period.to))),
  ])
  const currencies = [...new Set(involved.map((c) => c.currency))]
  const maturity = maturityNote(period.to, today)

  const table = (title: string, key: 'angle_id' | 'concept_id', names: Map<string, { code: string; title: string }>) => {
    // One row per item and currency: money in two currencies is never added together.
    const cells = new Map<string, { id: string; currency: string; lines: AdLine[]; clients: Set<string>; crmClients: Set<string>; crmLines: AdLine[] }>()
    for (const p of performances) {
      for (const line of p.ads) {
        const id = line.ad[key]
        if (!id || !names.has(id) || !line.hasData) continue
        const k = `${id}|${p.client.currency}`
        const cell = cells.get(k) ?? { id, currency: p.client.currency, lines: [], clients: new Set<string>(), crmClients: new Set<string>(), crmLines: [] }
        cell.lines.push(line)
        cell.clients.add(p.client.id)
        // A rate needs both halves: only ads that can have outcomes (CRM linked, Meta id on file) go into one.
        if (p.hasCrm && line.ad.external_id) { cell.crmLines.push(line); cell.crmClients.add(p.client.id) }
        cells.set(k, cell)
      }
    }
    const rows = [...cells.values()].map((cell) => {
      const all = makeLine(cell.lines.flatMap((l) => l.rows), [], false)
      const crm = makeLine(cell.crmLines.flatMap((l) => l.rows), cell.crmLines.flatMap((l) => l.funnel), true)
      return { ...cell, all, crm, o: crm.outcomes! }
    }).sort((a, b) => b.all.delivery.spend - a.all.delivery.spend)
    const held = <span className="text-xs text-[var(--color-muted)]">too few to show</span>
    return (
      <Panel title={title} note={`${treatment.name}, ${fmtDate(period.from)} to ${fmtDate(period.to)}. Outcomes are by enquiry cohort and only from ads with a Meta id at clients with a linked CRM.`}>
        {rows.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead>
                <tr>
                  <th className={TH}>{title.replace('By ', '')}</th><th className={TH}>Clients</th><th className={TH}>Spend</th><th className={TH}>Impr.</th><th className={TH} title={DEFINITIONS.ctr.of}>CTR</th>
                  <th className={TH}>Enquiries</th><th className={TH} title="ad spend at clients with outcomes, per enquiry">Cost / enquiry</th>
                  <th className={TH} title={DEFINITIONS.qualification_rate.of}>Qualification rate</th><th className={TH} title={DEFINITIONS.booking_rate.of}>Booking rate</th>
                  <th className={TH} title="ad spend at clients with outcomes, per qualified enquiry">Cost / qualified</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const enough = r.o.leads >= MIN_ENQUIRIES
                  const name = names.get(r.id)!
                  const m = (v: number | null | undefined) => fmtMoney(v, r.currency)
                  return (
                    <tr key={`${r.id}|${r.currency}`}>
                      <td className={`${TD} min-w-48`}><span className={CODE}>{name.code}</span> {name.title}{currencies.length > 1 ? <span className="block text-xs text-[var(--color-muted)]">{r.currency}</span> : null}</td>
                      <td className={`${TD} whitespace-nowrap tabular-nums`}>n = {r.clients.size}<span className="block text-xs text-[var(--color-muted)]">{r.crmClients.size} with outcomes</span></td>
                      <td className={`${TD} tabular-nums`}>{m(r.all.delivery.spend)}</td>
                      <td className={`${TD} tabular-nums`}>{fmtCount(r.all.delivery.impressions)}</td>
                      <td className={`${TD} tabular-nums`}>{fmtRate(r.all.metrics.ctr)}</td>
                      <td className={`${TD} tabular-nums`}>{r.crmClients.size ? r.o.leads : '—'}</td>
                      <td className={`${TD} tabular-nums`}>{!r.crmClients.size ? '—' : enough ? m(div(r.crm.delivery.spend, r.o.leads)) : held}</td>
                      <td className={`${TD} tabular-nums`}>{!r.crmClients.size ? '—' : enough ? fmtRate(r.crm.metrics.qualification_rate) : held}</td>
                      <td className={`${TD} tabular-nums`}>{!r.crmClients.size ? '—' : enough ? fmtRate(r.crm.metrics.booking_rate) : held}</td>
                      <td className={`${TD} tabular-nums`}>{!r.crmClients.size ? '—' : enough && r.o.qualified >= 3 ? m(r.crm.metrics.cpql) : held}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty>No ad classified under {title.replace('By ', 'an ').toLowerCase()} of this treatment has figures in this period.</Empty>}
      </Panel>
    )
  }

  return (
    <>
      {caveat}
      {picker}
      {maturity ? <Caveat>{maturity}</Caveat> : null}
      <p className="text-xs leading-5 text-[var(--color-muted)]">
        {involved.length} client{involved.length === 1 ? '' : 's'} run {treatment.name}; {performances.filter((p) => p.hasCrm).length} of them {performances.filter((p) => p.hasCrm).length === 1 ? 'has' : 'have'} a linked CRM. Clients are counted, not named, in the rows below.
        {currencies.length > 1 ? ` Clients bill in ${currencies.join(' and ')}; each currency has its own row.` : ''}
      </p>
      {table('By angle', 'angle_id', new Map(angles.map((a) => [a.id, a])))}
      {table('By concept', 'concept_id', new Map(concepts.filter((c) => !c.client_id).map((c) => [c.id, c])))}
    </>
  )
}
