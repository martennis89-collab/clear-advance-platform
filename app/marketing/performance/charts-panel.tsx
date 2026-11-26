import { BarChart, FunnelChart, HBarChart, LineChart } from '@/components/marketing/charts'
import { Panel } from '@/components/marketing/ui'
import { groupLines, type ClientPerformance } from '@/lib/marketing/funnel'
import { fmtCount, fmtMoney, fmtRate } from '@/lib/marketing/metrics'
import { compareGroups, dailyEnquiries, dailySpend, funnelStages, loadFunnelDaily, weeklyCosts, weeklyOutcomes } from '@/lib/marketing/series'
import { list, type Db } from '@/lib/marketing/service'
import type { Settings } from '@/lib/marketing/types'

const weekLabel = (iso: string) => `w/c ${new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`
const EVENT = 'Event date: spend as the platform reported it, on the day it was spent. A day with no figures on file is a gap, not a zero.'
const COHORT = 'Enquiry cohort: enquiries counted on the day they were created, with whatever has happened to them since. Recent weeks will still rise.'

/**
 * The client overview's charts. Every series comes from lib/marketing/series.ts
 * over the figures the page has already loaded, plus enquiry counts by day
 * from the count-only mkt_funnel_daily. Each caption says which basis it is on.
 */
export async function PerformanceCharts({ db, p, settings }: { db: Db; p: ClientPerformance; settings: Settings }) {
  const money = (v: number) => fmtMoney(v, p.client.currency)
  const min = Number(settings.thresholds?.min_leads_for_promising ?? 8)
  const daily = p.hasCrm && p.client.organization_id ? await loadFunnelDaily(db, p.client.organization_id, p.from, p.to) : null
  const spend = dailySpend(p.rows, p.from, p.to)
  const enquiries = dailyEnquiries(daily, p.from, p.to)
  const outcomes = weeklyOutcomes(daily, p.from, p.to)
  const costs = weeklyCosts(p.rows, daily, p.from, p.to, min)
  const noCrm = p.hasCrm ? 'The enquiry counts by day could not be read.' : 'No CRM is linked to this client, so enquiries are unknown, not zero.'

  // Concept comparison from ad lines: spend by event date, qualified enquiries matched to the ad by exact identifier.
  const { groups, unclassified } = groupLines(p.ads.filter((a) => a.hasData), (l) => l.ad.concept_id)
  const conceptIds = [...groups.keys()]
  const codes = conceptIds.length ? new Map((await list<{ id: string; code: string }>(db.from('mkt_concepts').select('id, code').in('id', conceptIds), 'concepts')).map((c) => [c.id, c.code])) : new Map<string, string>()
  const compared = compareGroups([
    ...[...groups].map(([id, line]) => ({ key: id, label: codes.get(id) ?? 'Concept', spend: line.delivery.spend, qualified: line.outcomes?.qualified ?? 0 })),
    ...(unclassified ? [{ key: 'none', label: 'Unclassified ads', spend: unclassified.delivery.spend, qualified: unclassified.outcomes?.qualified ?? 0 }] : []),
  ], min)
  const stages = p.outcomes ? funnelStages(p.outcomes) : []

  return (
    <Panel title="Charts" note={`The same figures as above, over time. Costs and comparisons below ${min} in their denominator are suppressed or greyed (the "minimum enquiries for a promising read" in Settings).`}>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <LineChart title="Ad spend by day" caption={EVENT} series={[{ name: 'Spend', points: spend }]} format={money} empty="No delivery figures on file for this period." />
        {enquiries ? (
          <LineChart title="Enquiries by day" caption={COHORT} series={[{ name: 'Enquiries', points: enquiries }]} format={fmtCount} empty="No enquiries in this period." />
        ) : <LineChart title="Enquiries by day" caption={`${COHORT} ${noCrm}`} series={[]} format={fmtCount} empty={noCrm} />}
        <BarChart
          title="Consultation outcomes by enquiry week"
          caption={`${COHORT} Booked, attended and accepted treatment, for the enquiries created in each week.`}
          categories={(outcomes ?? []).map((w) => weekLabel(w.week))}
          series={outcomes ? [{ name: 'Booked', values: outcomes.map((w) => w.booked) }, { name: 'Attended', values: outcomes.map((w) => w.attended) }, { name: 'Accepted', values: outcomes.map((w) => w.won) }] : []}
          format={fmtCount}
          empty={outcomes ? 'Not enough data to draw.' : noCrm}
        />
        <BarChart
          title="Acquisition costs by week"
          caption={`Mixed basis, said plainly: the week's spend by event date divided by the enquiries created that week (cohort). A cost is not shown where fewer than ${min} enquiries, qualified enquiries or bookings stand under it.`}
          categories={(costs ?? []).map((w) => weekLabel(w.week))}
          series={costs ? [{ name: 'Per enquiry', values: costs.map((w) => w.cpl) }, { name: 'Per qualified', values: costs.map((w) => w.cpql) }, { name: 'Per booked', values: costs.map((w) => w.cpb) }] : []}
          format={money}
          nullLabel={`not shown (under ${min})`}
          empty={costs ? `No week has ${min} or more enquiries yet.` : noCrm}
        />
        <FunnelChart
          title="Funnel for the period"
          caption={`${COHORT} Each stage as a share of the stage before it.`}
          steps={stages.map((s) => ({ label: s.label, value: s.value, note: s.ofPrevious === null ? 'all enquiries' : `${fmtRate(s.ofPrevious)} of previous` }))}
          empty={p.outcomes ? 'No enquiries in this period.' : noCrm}
        />
        <HBarChart
          title="Cost per qualified enquiry by concept"
          caption={`Spend by event date over qualified enquiries matched to the concept's ads by exact Meta id (cohort). Observational: the platform chose what to deliver. n is the qualified enquiries behind each bar; under ${min} it is greyed and too few to compare.`}
          rows={compared.map((c) => ({ label: c.label, value: c.value, note: `n = ${c.n} · ${money(c.spend)} spent`, muted: c.small }))}
          format={money}
          empty={p.hasCrm ? 'No ad with delivery has a matched qualified enquiry in this period.' : noCrm}
        />
      </div>
    </Panel>
  )
}
