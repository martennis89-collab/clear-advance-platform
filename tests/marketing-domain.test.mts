import assert from 'node:assert/strict'
import test from 'node:test'
import { PRODUCTION_STANDARD, buildBrief, diversity, productionPrompt, scanCopy, type BriefInput, type DiversitySubject } from '../lib/marketing/brief.ts'
import { guessMapping, parseCsv, planPerformanceImport, toCsv } from '../lib/marketing/csv.ts'
import { DEFAULT_INPUTS, conceptsForBudget, economics, scenario, type EconomicsInputs } from '../lib/marketing/economics.ts'
import { assessEvidence, recommend, twoProportionTest, type VariantFigures } from '../lib/marketing/evidence.ts'
import { bottleneck, fmtCount, fmtMoney, fmtRate, funnelMetrics, maturityNote, sumDelivery, sumOutcomes, type Delivery, type Outcomes } from '../lib/marketing/metrics.ts'
import { adSetName, campaignName, creativeName, nextShort, parseCreativeName, shortOf } from '../lib/marketing/naming.ts'
import { applicability, awarenessCoverage, evidenceStatus, operationalStatus, summariseAngle, summariseConcept, type CellSummary, type ConceptRecords } from '../lib/marketing/status.ts'
import type { Override } from '../lib/marketing/types.ts'

/**
 * The Marketing OS's rules, with no database. Every expected number below was
 * worked out by hand and is written next to the inputs it came from.
 */

// ------------------------------------------------------------------ status
const records = (o: Partial<ConceptRecords> = {}): ConceptRecords => ({ briefs: [], assets: [], ads: [], experiments: [], ...o })
const ad = (publication_status: string, delivery_status = 'unknown') => ({ publication_status, delivery_status, last_delivery_on: null }) as ConceptRecords['ads'][number]
const asset = (status: string) => ({ status }) as ConceptRecords['assets'][number]
const brief = (status: string) => ({ status }) as ConceptRecords['briefs'][number]
const experiment = (status: string, evidence_status: string | null = null, evaluated_at: string | null = null) =>
  ({ status, evidence_status, evaluated_at, review_date: null }) as ConceptRecords['experiments'][number]

const TODAY = '2026-11-25T00:00:00.000Z'

test('operational status takes the furthest-along thing, in a fixed order of precedence', () => {
  const everything = { briefs: [brief('approved')], assets: [asset('ready'), asset('approved'), asset('in_review'), asset('draft')] }
  // Delivering beats everything else that exists.
  assert.equal(operationalStatus(records({ ...everything, ads: [ad('paused'), ad('published', 'delivering'), ad('published', 'no_delivery')] })), 'active_delivery')
  // Published beats every production state.
  assert.equal(operationalStatus(records({ ...everything, ads: [ad('published', 'no_delivery'), ad('paused')] })), 'published')
  // Then the assets, furthest first.
  assert.equal(operationalStatus(records({ ...everything, ads: [ad('paused')] })), 'ready_to_publish')
  assert.equal(operationalStatus(records({ briefs: [brief('approved')], assets: [asset('approved'), asset('in_review'), asset('draft')], ads: [ad('paused')] })), 'approved')
  assert.equal(operationalStatus(records({ briefs: [brief('approved')], assets: [asset('in_review'), asset('draft')], ads: [ad('paused')] })), 'awaiting_review')
  assert.equal(operationalStatus(records({ briefs: [brief('draft')], assets: [asset('draft')], ads: [ad('paused')] })), 'in_production')
  assert.equal(operationalStatus(records({ assets: [asset('revision_requested')] })), 'in_production')
  // Paused beats a brief: what ran and was stopped says more than a document.
  assert.equal(operationalStatus(records({ briefs: [brief('approved'), brief('draft')], ads: [ad('paused')] })), 'paused')
  assert.equal(operationalStatus(records({ ads: [ad('paused')] })), 'paused')
  // An approved brief with nothing made yet is in production; any other brief is just a brief.
  assert.equal(operationalStatus(records({ briefs: [brief('approved'), brief('draft')] })), 'in_production')
  assert.equal(operationalStatus(records({ briefs: [brief('draft')] })), 'brief_created')
  assert.equal(operationalStatus(records({ briefs: [brief('in_review')] })), 'brief_created')
  // Archived only when everything that exists is archived; and that beats "planned".
  assert.equal(operationalStatus(records({ briefs: [brief('archived')], assets: [asset('archived')], ads: [ad('archived', 'delivering')], planned: true })), 'archived')
  assert.equal(operationalStatus(records({ planned: true })), 'planned')
  assert.equal(operationalStatus(records()), 'not_planned')
  assert.equal(operationalStatus(records({ planned: false })), 'not_planned')
})

test('published is not delivering, and delivery alone is not publication', () => {
  for (const delivery of ['unknown', 'no_delivery', 'stopped']) {
    assert.equal(operationalStatus(records({ ads: [ad('published', delivery)] })), 'published', delivery)
  }
  assert.equal(operationalStatus(records({ ads: [ad('published', 'delivering')] })), 'active_delivery')
  // An archived ad that was once delivering is not delivery.
  assert.notEqual(operationalStatus(records({ ads: [ad('archived', 'delivering')], briefs: [brief('draft')] })), 'active_delivery')
  // A paused ad the platform still reports as delivering is not counted as published-and-delivering.
  assert.equal(operationalStatus(records({ ads: [ad('paused', 'delivering')] })), 'paused')
})

test('an ad that exists and is not archived never reads as archived', () => {
  // What an import leaves behind for an ad that ran last month: publication unknown, delivery stopped.
  assert.equal(operationalStatus(records({ ads: [ad('unknown', 'stopped')] })), 'paused')
  // An ad set up by hand and not yet published, or imported with nothing known about it.
  assert.equal(operationalStatus(records({ ads: [ad('not_published')] })), 'planned')
  assert.equal(operationalStatus(records({ ads: [ad('unknown')] })), 'planned')
  assert.equal(operationalStatus(records({ ads: [ad('not_published')], briefs: [brief('draft')] })), 'brief_created')
})

test('an approved asset with no ad is approved; a generated asset alone is in production and has been tested by nobody', () => {
  assert.equal(operationalStatus(records({ assets: [asset('approved')] })), 'approved')
  const generated = records({ assets: [asset('draft')] })
  assert.equal(operationalStatus(generated), 'in_production')
  assert.equal(evidenceStatus(generated, TODAY, 60), 'untested')
  // Even delivering, a concept nobody set up an experiment for is untested: the two statuses are separate.
  assert.equal(evidenceStatus(records({ ads: [ad('published', 'delivering')] }), TODAY, 60), 'untested')
})

test('evidence comes from evaluated experiments only, and the latest evaluation decides', () => {
  assert.equal(evidenceStatus(records(), TODAY, 60), 'untested')
  assert.equal(evidenceStatus(records({ experiments: [experiment('draft'), experiment('planned'), experiment('cancelled')] }), TODAY, 60), 'untested')
  // Running with no evaluation: it is being tested, it has shown nothing.
  assert.equal(evidenceStatus(records({ experiments: [experiment('running')] }), TODAY, 60), 'insufficient_data')
  assert.equal(evidenceStatus(records({ experiments: [experiment('in_review')] }), TODAY, 60), 'insufficient_data')
  // A completed experiment nobody evaluated proves nothing.
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', null, null)] }), TODAY, 60), 'untested')
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'promising', null)] }), TODAY, 60), 'untested')
  // Latest wins, whichever order they are listed in.
  const older = experiment('completed', 'promising', '2026-11-01T10:00:00.000Z')
  const newer = experiment('completed', 'unsuccessful', '2026-11-20T10:00:00.000Z')
  assert.equal(evidenceStatus(records({ experiments: [older, newer] }), TODAY, 60), 'unsuccessful')
  assert.equal(evidenceStatus(records({ experiments: [newer, older] }), TODAY, 60), 'unsuccessful')
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'inconclusive', '2026-11-21T10:00:00.000Z'), newer, older] }), TODAY, 60), 'inconclusive')
})

test('good evidence goes stale; bad evidence does not, and nothing goes stale while a new test runs', () => {
  const old = '2026-09-01T00:00:00.000Z' // 85 days before TODAY
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'promising', old)] }), TODAY, 60), 'needs_retesting')
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'validated', old)] }), TODAY, 60), 'needs_retesting')
  // Within the window it stands. Exactly at the limit is not yet past it.
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'promising', old)] }), TODAY, 90), 'promising')
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'promising', '2026-09-26T00:00:00.000Z')] }), TODAY, 60), 'promising')
  // A retest in progress: the old result stands until the new one is evaluated.
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'promising', old), experiment('running')] }), TODAY, 60), 'promising')
  // What failed, failed. Age does not turn it into "worth another go".
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'unsuccessful', old)] }), TODAY, 60), 'unsuccessful')
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'inconclusive', old)] }), TODAY, 60), 'inconclusive')
  assert.equal(evidenceStatus(records({ experiments: [experiment('completed', 'insufficient_data', old)] }), TODAY, 60), 'insufficient_data')
})

test('applicability: a missing verified fact holds a concept for review, and a person overrules the rule both ways', () => {
  const needs = { requires: ['financing', 'pricing'] }
  assert.deepEqual(applicability({ requires: [] }, { verified_facts: [] }), { status: 'applicable', reason: null, decidedBy: 'rule' })
  assert.deepEqual(applicability(needs, { verified_facts: ['financing', 'pricing', 'scanner'] }), { status: 'applicable', reason: null, decidedBy: 'rule' })

  const partly = applicability(needs, { verified_facts: ['pricing'] })
  assert.equal(partly.status, 'requires_review')
  assert.equal(partly.decidedBy, 'rule')
  assert.equal(partly.reason, 'Needs verified: financing terms')
  assert.equal(applicability(needs, { verified_facts: [] }).reason, 'Needs verified: financing terms, published pricing')
  // A fact with no label is still named, never dropped.
  assert.match(applicability({ requires: ['something_new'] }, { verified_facts: [] }).reason!, /something_new/)

  // A person says it applies although the fact is missing...
  assert.deepEqual(applicability(needs, { verified_facts: [] }, { applicability: 'applicable', applicability_reason: 'Clinic confirmed by phone' }),
    { status: 'applicable', reason: 'Clinic confirmed by phone', decidedBy: 'person' })
  // ...and says it does not although every fact is there.
  assert.deepEqual(applicability(needs, { verified_facts: ['financing', 'pricing'] }, { applicability: 'not_applicable', applicability_reason: null }),
    { status: 'not_applicable', reason: null, decidedBy: 'person' })
  // An override row that says nothing about applicability leaves the rule in charge.
  assert.equal(applicability(needs, { verified_facts: [] }, { applicability: null, applicability_reason: 'ignored' }).decidedBy, 'rule')
})

const override = (o: Partial<Override>): Override => ({
  id: 'o', client_treatment_id: 'ct', entity_type: 'concept', entity_id: 'c', applicability: null, applicability_reason: null, fields: {},
  manual_operational: null, manual_evidence: null, manual_reason: null, updated_by: null, updated_at: TODAY, ...o,
})

test('a cell is derived from its records, and a manual override is applied on top and flagged', () => {
  const r = records({
    briefs: [brief('approved')],
    assets: [asset('approved'), asset('archived')],
    ads: [ad('published', 'delivering'), ad('published', 'delivering'), ad('paused')],
    experiments: [experiment('completed', 'promising', '2026-11-10T00:00:00.000Z'), experiment('completed', 'inconclusive', '2026-10-10T00:00:00.000Z'), experiment('running')],
  })
  const cell = summariseConcept({ requires: [] }, { verified_facts: [] }, r, null, TODAY, 60)
  assert.deepEqual(cell, {
    operational: 'active_delivery', evidence: 'promising', applicability: 'applicable', applicabilityReason: null,
    manual: { operational: false, evidence: false, reason: null },
    creatives: 1, activeAds: 2, completedExperiments: 2, runningExperiments: 1, lastTested: '2026-11-10T00:00:00.000Z',
  })

  const overruled = summariseConcept({ requires: [] }, { verified_facts: [] }, r, override({ manual_operational: 'paused', manual_evidence: 'unsuccessful', manual_reason: 'Clinic asked us to stop' }), TODAY, 60)
  assert.equal(overruled.operational, 'paused')
  assert.equal(overruled.evidence, 'unsuccessful')
  assert.deepEqual(overruled.manual, { operational: true, evidence: true, reason: 'Clinic asked us to stop' })
  // The counts underneath are still the real ones.
  assert.equal(overruled.activeAds, 2)

  const oneOnly = summariseConcept({ requires: [] }, { verified_facts: [] }, r, override({ manual_evidence: 'validated' }), TODAY, 60)
  assert.equal(oneOnly.operational, 'active_delivery')
  assert.deepEqual(oneOnly.manual, { operational: false, evidence: true, reason: null })
})

const cell = (o: Partial<CellSummary> = {}): CellSummary => ({
  operational: 'not_planned', evidence: 'untested', applicability: 'applicable', applicabilityReason: null,
  manual: { operational: false, evidence: false, reason: null }, creatives: 0, activeAds: 0, completedExperiments: 0, runningExperiments: 0, lastTested: null, ...o,
})

test('an angle shows the strongest evidence and the furthest-along work among its concepts', () => {
  const angle = summariseAngle([
    cell({ operational: 'brief_created', evidence: 'inconclusive', creatives: 1, completedExperiments: 1, lastTested: '2026-10-01T00:00:00.000Z' }),
    cell({ operational: 'active_delivery', evidence: 'promising', creatives: 2, activeAds: 3, completedExperiments: 1, runningExperiments: 1, lastTested: '2026-11-01T00:00:00.000Z' }),
    cell({ operational: 'paused', evidence: 'untested' }),
  ])
  assert.equal(angle.operational, 'active_delivery')
  assert.equal(angle.evidence, 'promising')
  assert.equal(angle.applicability, 'applicable')
  assert.deepEqual([angle.creatives, angle.activeAds, angle.completedExperiments, angle.runningExperiments], [3, 3, 2, 1])
  assert.equal(angle.lastTested, '2026-11-01T00:00:00.000Z')
  assert.equal(summariseAngle([cell({ evidence: 'promising' }), cell({ evidence: 'validated' })]).evidence, 'validated')
  assert.equal(summariseAngle([cell({ evidence: 'needs_retesting' }), cell({ evidence: 'inconclusive' })]).evidence, 'needs_retesting')
})

test('one unsuccessful concept does not make an angle unsuccessful while another of its concepts is open', () => {
  assert.equal(summariseAngle([cell({ evidence: 'unsuccessful' }), cell({ evidence: 'inconclusive' })]).evidence, 'inconclusive')
  assert.equal(summariseAngle([cell({ evidence: 'unsuccessful' }), cell({ evidence: 'insufficient_data' })]).evidence, 'insufficient_data')
  assert.equal(summariseAngle([cell({ evidence: 'unsuccessful' }), cell({ evidence: 'untested' })]).evidence, 'untested')
  // Every concept that exists failed: now the angle has.
  assert.equal(summariseAngle([cell({ evidence: 'unsuccessful' }), cell({ evidence: 'unsuccessful' })]).evidence, 'unsuccessful')
})

test('concepts that do not apply to the client are left out of the angle', () => {
  const angle = summariseAngle([
    cell({ applicability: 'not_applicable', operational: 'active_delivery', evidence: 'validated', creatives: 5, activeAds: 2, manual: { operational: true, evidence: false, reason: null } }),
    cell({ applicability: 'requires_review', operational: 'brief_created', evidence: 'untested', creatives: 1 }),
  ])
  assert.equal(angle.operational, 'brief_created')
  assert.equal(angle.evidence, 'untested')
  assert.equal(angle.applicability, 'requires_review')
  assert.equal(angle.creatives, 1)
  assert.equal(angle.activeAds, 0)
  assert.equal(angle.manual.operational, false)

  assert.equal(summariseAngle([cell({ applicability: 'requires_review' }), cell({ applicability: 'applicable' })]).applicability, 'applicable')
  // Nothing applies: the angle does not apply, and still reports what exists.
  const none = summariseAngle([cell({ applicability: 'not_applicable', operational: 'paused' })])
  assert.equal(none.applicability, 'not_applicable')
  assert.equal(none.operational, 'paused')
  // No concepts at all: nothing can be said, so it is held for review rather than called applicable.
  const empty = summariseAngle([])
  assert.deepEqual([empty.operational, empty.evidence, empty.applicability], ['not_planned', 'untested', 'requires_review'])
  // A manual override on any counted concept is carried up.
  assert.deepEqual(summariseAngle([cell({ manual: { operational: false, evidence: true, reason: 'x' } }), cell()]).manual, { operational: false, evidence: true, reason: null })
})

test('awareness coverage counts concepts per level, and active ones separately', () => {
  const coverage = awarenessCoverage([
    { awareness: [1, 2], active: true },
    { awareness: [2, 3], active: false },
    { awareness: [5], active: true },
    { awareness: [], active: true },
  ])
  assert.deepEqual(coverage, [
    { level: 1, total: 1, active: 1 },
    { level: 2, total: 2, active: 1 },
    { level: 3, total: 1, active: 0 },
    { level: 4, total: 0, active: 0 },
    { level: 5, total: 1, active: 1 },
  ])
  assert.equal(awarenessCoverage([]).length, 5)
})

// ----------------------------------------------------------------- metrics
const delivery = (o: Partial<Delivery> = {}): Delivery => ({ spend: 0, impressions: 0, reach: null, clicks: 0, landingViews: null, platformLeads: null, ...o })
const outcomes = (o: Partial<Outcomes> = {}): Outcomes => ({ leads: 0, contacted: 0, qualified: 0, booked: 0, attended: 0, won: 0, lost: 0, salesCount: 0, salesMinor: 0, currency: null, ...o })
const close = (actual: number | null, expected: number, tolerance = 1e-9) => {
  assert.ok(actual !== null && Math.abs(actual - expected) <= tolerance, `expected ${expected}, got ${actual}`)
}
const RATES = ['cpm', 'ctr', 'cpc', 'lp_conversion', 'cpl', 'contact_rate', 'qualification_rate', 'cpql', 'booking_rate', 'cpb', 'attendance_rate', 'cpa', 'acceptance_rate', 'start_rate', 'cps_ads', 'cps_total']

test('every rate divides by what its name says', () => {
  // 500 spent, 100,000 impressions, 1,500 clicks, 1,000 landing page views;
  // 50 enquiries -> 40 contacted, 20 qualified, 10 booked -> 8 attended -> 2 accepted, 6,000.00 contracted.
  const d = delivery({ spend: 500, impressions: 100_000, clicks: 1_500, landingViews: 1_000 })
  const o = outcomes({ leads: 50, contacted: 40, qualified: 20, booked: 10, attended: 8, won: 2, salesCount: 2, salesMinor: 600_000, currency: 'EUR' })
  const m = funnelMetrics(d, o)
  close(m.cpm, 5) // 500 / 100,000 * 1,000
  close(m.ctr, 0.015) // 1,500 / 100,000 impressions
  close(m.cpc, 500 / 1500)
  close(m.lp_conversion, 0.05) // 50 enquiries / 1,000 landing views
  close(m.cpl, 10)
  close(m.contact_rate, 0.8) // of enquiries
  close(m.qualification_rate, 0.4) // of enquiries
  close(m.cpql, 25)
  close(m.booking_rate, 0.2) // of ENQUIRIES, not of qualified
  close(m.cpb, 50)
  close(m.attendance_rate, 0.8) // of BOOKED
  close(m.cpa, 62.5)
  close(m.acceptance_rate, 0.25) // of ATTENDED
  close(m.start_rate, 0.04) // of enquiries
  close(m.cps_ads, 250)
  assert.equal(m.contracted, 6000) // minor units / 100
  assert.deepEqual([m.spend, m.impressions, m.clicks, m.leads, m.booked, m.attended, m.won], [500, 100_000, 1_500, 50, 10, 8, 2])
})

test('total marketing cost exists only when the fees are known, and a fee per booking is charged per booking', () => {
  const d = delivery({ spend: 500, impressions: 100_000, clicks: 1_500 })
  const o = outcomes({ leads: 50, qualified: 20, booked: 10, attended: 8, won: 2 })
  // Without fees the total is unknown. It is not quietly equal to ad spend.
  for (const fees of [undefined, null]) {
    const m = funnelMetrics(d, o, fees)
    assert.equal(m.total_cost, null)
    assert.equal(m.cps_total, null)
    close(m.cps_ads, 250)
  }
  // 500 ads + 300 retainer + 50 other + 20 x 10 bookings = 1,050; over 2 treatments = 525.
  const m = funnelMetrics(d, o, { retainer: 300, feePerBooking: 20, other: 50 })
  assert.equal(m.total_cost, 1050)
  close(m.cps_total, 525)
  // Fees known, nothing won: the cost is known and the cost per treatment is not.
  const none = funnelMetrics(d, outcomes({ leads: 50, booked: 10 }), { retainer: 300, feePerBooking: 20, other: 50 })
  assert.equal(none.total_cost, 1050)
  assert.equal(none.cps_total, null)
})

test('a zero denominator is null: never 0, never Infinity, never NaN', () => {
  const empty = funnelMetrics(delivery(), outcomes(), { retainer: 0, feePerBooking: 0, other: 0 })
  for (const key of RATES) assert.equal(empty[key], null, key)
  // Spend with nothing to divide it by.
  const spent = funnelMetrics(delivery({ spend: 200, landingViews: 0 }), outcomes(), { retainer: 100, feePerBooking: 10, other: 0 })
  for (const key of RATES) assert.equal(spent[key], null, key)
  assert.equal(spent.total_cost, 300)
  // Each stage on its own: enquiries but no bookings, bookings but nobody attended.
  const partial = funnelMetrics(delivery({ spend: 100, impressions: 1000, clicks: 0 }), outcomes({ leads: 5, booked: 0 }))
  assert.equal(partial.cpc, null)
  assert.equal(partial.cpb, null)
  assert.equal(partial.attendance_rate, null)
  assert.equal(partial.acceptance_rate, null)
  assert.equal(partial.booking_rate, 0) // a real zero: five enquiries, none booked
  for (const m of [empty, spent, partial]) for (const value of Object.values(m)) assert.ok(value === null || Number.isFinite(value))
})

test('landing page conversion is unknown when landing views are unknown', () => {
  assert.equal(funnelMetrics(delivery({ spend: 10, impressions: 100, clicks: 5, landingViews: null }), outcomes({ leads: 3 })).lp_conversion, null)
  close(funnelMetrics(delivery({ landingViews: 60 }), outcomes({ leads: 3 })).lp_conversion, 0.05)
})

test('delivery is summed across days, except reach, which is not additive', () => {
  const day = (o: Record<string, unknown>) => ({ spend: 0, impressions: 0, reach: null, clicks: 0, landing_views: null, platform_leads: null, ...o }) as Parameters<typeof sumDelivery>[0][number]
  const two = sumDelivery([day({ spend: 10.5, impressions: 1000, reach: 800, clicks: 20, landing_views: 15 }), day({ spend: '4.5', impressions: '500', reach: 400, clicks: 10 })])
  assert.equal(two.spend, 15)
  assert.equal(two.impressions, 1500)
  assert.equal(two.clicks, 30)
  // The same person can be reached on both days: 800 + 400 would over-count people.
  assert.equal(two.reach, null)
  // One day reported landing views, so the sum is known; nobody reported platform leads, so it is not.
  assert.equal(two.landingViews, 15)
  assert.equal(two.platformLeads, null)
  assert.equal(sumDelivery([day({ reach: 800 })]).reach, 800)
  assert.deepEqual(sumDelivery([]), { spend: 0, impressions: 0, reach: null, clicks: 0, landingViews: null, platformLeads: null })
})

test('outcomes are summed across campaign rows and contracted value comes from minor units', () => {
  const row = (o: Record<string, unknown>) => ({ campaign_ref: null, ad_ref: null, leads: 0, contacted: 0, qualified: 0, booked: 0, attended: 0, won: 0, lost: 0, sales_count: 0, sales_minor: 0, currency: null, ...o }) as Parameters<typeof sumOutcomes>[0][number]
  const o = sumOutcomes([row({ leads: 4, qualified: 2, won: 1, sales_count: 1, sales_minor: 250_050 }), row({ leads: 6, qualified: 1, lost: 2, sales_count: 2, sales_minor: 349_950, currency: 'EUR' })])
  assert.deepEqual([o.leads, o.qualified, o.won, o.lost, o.salesCount, o.salesMinor, o.currency], [10, 3, 1, 2, 3, 600_000, 'EUR'])
  assert.equal(funnelMetrics(delivery(), o).contracted, 6000)
  assert.equal(funnelMetrics(delivery(), outcomes({ salesMinor: 12_345 })).contracted, 123.45)
})

test('a recent period carries a note that its late stages are still arriving', () => {
  assert.match(maturityNote('2026-11-24', '2026-11-25')!, /ended 1 day ago/)
  assert.match(maturityNote('2026-11-15', '2026-11-25')!, /ended 10 days ago/)
  assert.match(maturityNote('2026-10-12', '2026-11-25')!, /ended 44 days ago/)
  assert.equal(maturityNote('2026-10-11', '2026-11-25'), null) // 45 days
  assert.equal(maturityNote('2026-01-01', '2026-11-25'), null)
  // A period that has not ended yet is never described with a negative number.
  const open = maturityNote('2026-11-30', '2026-11-25')!
  assert.match(open, /ended 0 days ago/)
  assert.doesNotMatch(open, /-\d/)
})

const THRESHOLDS = {
  min_impressions_for_delivery: 1000, min_spend_for_judgement: 30, min_leads_for_quality: 10, min_leads_for_promising: 8, min_attended_for_validated: 5,
  stale_days: 60, low_qualification_rate: 0.3, low_booking_rate: 0.3, low_attendance_rate: 0.6, low_acceptance_rate: 0.25,
}

test('the bottleneck is the first stage below its floor, and nothing is said about a handful of enquiries', () => {
  const m = (o: Partial<Outcomes>) => funnelMetrics(delivery({ spend: 100, impressions: 5000, clicks: 50 }), outcomes(o))
  // Nine enquiries, every rate terrible: too few to say anything.
  assert.equal(bottleneck(m({ leads: 9, qualified: 0 }), THRESHOLDS), null)
  // Both qualification and booking are low: qualification is named, because it comes first.
  assert.equal(bottleneck(m({ leads: 20, qualified: 2, booked: 1, attended: 0 }), THRESHOLDS)!.stage, 'qualification')
  assert.equal(bottleneck(m({ leads: 20, qualified: 10, booked: 4, attended: 1 }), THRESHOLDS)!.stage, 'booking')
  assert.equal(bottleneck(m({ leads: 20, qualified: 10, booked: 10, attended: 5, won: 0 }), THRESHOLDS)!.stage, 'attendance')
  assert.equal(bottleneck(m({ leads: 20, qualified: 10, booked: 10, attended: 8, won: 1 }), THRESHOLDS)!.stage, 'acceptance')
  assert.equal(bottleneck(m({ leads: 20, qualified: 10, booked: 10, attended: 8, won: 4 }), THRESHOLDS), null)
  // Exactly at a floor is not below it.
  assert.equal(bottleneck(m({ leads: 10, qualified: 3, booked: 3, attended: 3, won: 3 }), THRESHOLDS), null)
  // A rate that cannot be computed is not a bottleneck: nobody booked, so attendance is unknown, not zero.
  assert.equal(bottleneck({ leads: 20, qualification_rate: 0.5, booking_rate: 0.5, attendance_rate: null, acceptance_rate: null }, THRESHOLDS), null)
  // With no thresholds configured the guard still holds at ten enquiries.
  assert.equal(bottleneck(m({ leads: 9, qualified: 0 }), {}), null)
  assert.equal(bottleneck(m({ leads: 20, qualified: 0 }), {}), null)
})

test('formatters show an unknown figure as a dash, never as zero', () => {
  for (const f of [fmtMoney, fmtRate, fmtCount]) {
    assert.equal(f(null), '—')
    assert.equal(f(undefined), '—')
    assert.equal(f(Number.NaN), '—')
  }
  assert.equal(fmtRate(0.25), '25%')
  assert.equal(fmtRate(0.015), '1.5%')
  assert.equal(fmtRate(0), '0.0%')
  assert.equal(fmtCount(1234.4), '1,234')
  assert.equal(fmtCount(0), '0')
  assert.match(fmtMoney(1234.5, 'EUR'), /1,235/)
  assert.match(fmtMoney(12.5, 'EUR'), /12\.50/)
  assert.match(fmtMoney(0), /0/)
})

// --------------------------------------------------------------- economics
const INPUTS: EconomicsInputs = {
  adBudget: 1000, retainer: 300, feePerBooking: 20, otherFees: 50, costPerLead: 10,
  contactRate: 0.8, qualificationRate: 0.5, bookingRate: 0.3, attendanceRate: 0.5, acceptanceRate: 0.4,
  avgTreatmentValue: 3000, contributionMargin: 0.5, collectionRate: 0.8, otherCosts: 100,
}

test('economics, worked by hand end to end', () => {
  const e = economics(INPUTS)
  close(e.leads, 100) // 1000 / 10
  close(e.contacted, 80) // of enquiries
  close(e.qualified, 50) // of enquiries
  close(e.bookings, 30) // of enquiries
  close(e.attended, 15) // of bookings
  close(e.starts, 6) // of attended
  close(e.agencyFees, 950) // 300 + 50 + 20 x 30
  close(e.totalMarketingCost, 2050) // 1000 + 950 + 100
  close(e.adCostPerStart, 1000 / 6)
  close(e.totalCostPerStart, 2050 / 6)
  close(e.contractedRevenue, 18_000) // 6 x 3000
  close(e.collectedRevenue, 14_400) // 80% collected
  close(e.treatmentContribution, 9_000) // 50% margin on contracted
  close(e.contributionAfterMarketing, 6_950)
  close(e.breakEvenCostPerStart, 1_500) // 3000 x 50%
})

test('break-even accounts for a fee that grows with every booking', () => {
  // Each treatment needs 1 / (0.5 x 0.4) = 5 bookings, so costs 5 x 20 = 100 in booking fees and nets 1500 - 100 = 1400.
  // Fixed cost is 1000 + 300 + 50 + 100 = 1450, so 1450 / 1400 treatments break even.
  const e = economics(INPUTS)
  close(e.breakEvenStarts, 1450 / 1400)
  close(e.breakEvenLeadToStart, 1450 / 1400 / 100)
  // Check it IS break-even: at that many treatments, contribution equals total cost.
  const s = e.breakEvenStarts!
  close(s * 1500, 1450 + s * 5 * 20, 1e-6)
  // Without a booking fee it is simply fixed cost over contribution per treatment.
  close(economics({ ...INPUTS, feePerBooking: 0 }).breakEvenStarts, 1450 / 1500)
  // A booking fee larger than a treatment can ever repay: there is no break-even, and the answer says so.
  assert.equal(economics({ ...INPUTS, feePerBooking: 400 }).breakEvenStarts, null)
  assert.equal(economics({ ...INPUTS, feePerBooking: 400 }).breakEvenLeadToStart, null)
  assert.equal(economics({ ...INPUTS, attendanceRate: 0 }).breakEvenStarts, null)
})

test('nonsense inputs are clamped, and nothing comes out negative, infinite or NaN', () => {
  const finite = (e: ReturnType<typeof economics>) => { for (const [k, v] of Object.entries(e)) assert.ok(v === null || Number.isFinite(v), `${k} = ${v}`) }
  const negative = economics({ ...INPUTS, adBudget: -500, retainer: -1, feePerBooking: -5, otherFees: -5, otherCosts: -5, avgTreatmentValue: -3000 })
  finite(negative)
  assert.equal(negative.leads, 0)
  assert.equal(negative.agencyFees, 0)
  assert.equal(negative.totalMarketingCost, 0)
  assert.equal(negative.contractedRevenue, 0)

  // Rates above 100% are 100%: 100 enquiries cannot produce more than 100 of anything.
  const over = economics({ ...INPUTS, contactRate: 3, qualificationRate: 1.5, bookingRate: 2, attendanceRate: 9, acceptanceRate: 1.01, contributionMargin: 5, collectionRate: 2 })
  finite(over)
  assert.deepEqual([over.contacted, over.qualified, over.bookings, over.attended, over.starts], [100, 100, 100, 100, 100])
  assert.equal(over.treatmentContribution, over.contractedRevenue)
  assert.equal(over.collectedRevenue, over.contractedRevenue)

  const below = economics({ ...INPUTS, bookingRate: -0.5 })
  assert.equal(below.bookings, 0)
  assert.equal(below.starts, 0)

  const nan = economics({ ...INPUTS, adBudget: Number.NaN, bookingRate: Number.NaN, costPerLead: Number.POSITIVE_INFINITY, avgTreatmentValue: Number.NaN })
  finite(nan)
  assert.equal(nan.leads, 0)
  assert.equal(nan.starts, 0)
})

test('a cost per enquiry of zero means no forecast, not infinitely many enquiries', () => {
  const e = economics({ ...INPUTS, costPerLead: 0 })
  assert.equal(e.leads, 0)
  assert.equal(e.starts, 0)
  assert.equal(e.adCostPerStart, null)
  assert.equal(e.totalCostPerStart, null)
  assert.equal(e.breakEvenLeadToStart, null)
  // The costs are still the costs.
  assert.equal(e.totalMarketingCost, 1450)
  assert.equal(e.contributionAfterMarketing, -1450)
})

test('scenarios are ordered: conservative below expected below optimistic', () => {
  assert.equal(scenario(DEFAULT_INPUTS, 'expected'), DEFAULT_INPUTS)
  const [low, mid, high] = (['conservative', 'expected', 'optimistic'] as const).map((k) => economics(scenario(DEFAULT_INPUTS, k)))
  assert.ok(low.starts < mid.starts && mid.starts < high.starts)
  assert.ok(low.leads < mid.leads && mid.leads < high.leads)
  assert.ok(low.contributionAfterMarketing < mid.contributionAfterMarketing && mid.contributionAfterMarketing < high.contributionAfterMarketing)
  assert.ok(low.totalCostPerStart! > mid.totalCostPerStart! && mid.totalCostPerStart! > high.totalCostPerStart!)
  // The cost per enquiry moves the other way, and an optimistic rate never passes 100%.
  assert.ok(scenario(DEFAULT_INPUTS, 'conservative').costPerLead > DEFAULT_INPUTS.costPerLead)
  assert.ok(scenario(DEFAULT_INPUTS, 'optimistic').costPerLead < DEFAULT_INPUTS.costPerLead)
  assert.equal(scenario({ ...DEFAULT_INPUTS, contactRate: 0.95 }, 'optimistic').contactRate, 1)
  // The budget is the same in every case: a scenario changes the funnel, not the spend.
  assert.equal(scenario(DEFAULT_INPUTS, 'conservative').adBudget, DEFAULT_INPUTS.adBudget)
})

test('concepts for a budget are read from the agency table, at and between its rows', () => {
  const table = [
    { monthly: 1000, min: 5, max: 8 }, { monthly: 400, min: 3, max: 4 }, { monthly: 3000, min: 8, max: 15 },
    { monthly: 500, min: 4, max: 5 }, { monthly: 750, min: 4, max: 6 }, { monthly: 1500, min: 6, max: 10 },
  ] // deliberately unsorted
  assert.deepEqual(conceptsForBudget(300, table), { min: 3, max: 4 }) // below the first row: the smallest range
  assert.deepEqual(conceptsForBudget(400, table), { min: 3, max: 4 })
  assert.deepEqual(conceptsForBudget(499.99, table), { min: 3, max: 4 })
  assert.deepEqual(conceptsForBudget(500, table), { min: 4, max: 5 })
  assert.deepEqual(conceptsForBudget(600, table), { min: 4, max: 5 }) // between rows: the row below
  assert.deepEqual(conceptsForBudget(2999, table), { min: 6, max: 10 })
  assert.deepEqual(conceptsForBudget(3000, table), { min: 8, max: 15 })
  assert.deepEqual(conceptsForBudget(50_000, table), { min: 8, max: 15 }) // above the last
  assert.equal(conceptsForBudget(1000, []), null)
  assert.equal(conceptsForBudget(0, table), null)
  assert.equal(conceptsForBudget(-100, table), null)
  assert.equal(conceptsForBudget(Number.NaN, table), null)
})

// ---------------------------------------------------------------- evidence
const variant = (label: string, d: Partial<Delivery>, o: Partial<Outcomes> | null, isControl = false): VariantFigures =>
  ({ label, isControl, delivery: delivery(d), outcomes: o === null ? null : outcomes(o), days: 14 })
const assess = (variants: VariantFigures[], o: { design?: 'observational' | 'controlled'; daysSinceEnd?: number; confounders?: string } = {}) =>
  assessEvidence({ design: o.design ?? 'observational', variants, confounders: o.confounders ?? '', daysSinceEnd: o.daysSinceEnd ?? 60, thresholds: THRESHOLDS })

test('delivery is judged before anything else: an ad nobody saw has not failed', () => {
  // 500 impressions, and outcomes that would otherwise read as a clear failure.
  const unseen = assess([variant('A', { impressions: 500, spend: 200 }, { leads: 50, qualified: 1 })])
  assert.equal(unseen.suggested, 'insufficient_data')
  assert.equal(unseen.confidence, 'low')
  assert.equal(unseen.comparison, null)
  assert.match(unseen.reasons.join(' '), /Investigate delivery before judging/)
  // ...and outcomes that would otherwise read as a success.
  assert.equal(assess([variant('A', { impressions: 999, spend: 200 }, { leads: 50, qualified: 40, attended: 20, won: 10 })]).suggested, 'insufficient_data')
  // Seen, but almost nothing spent.
  assert.equal(assess([variant('A', { impressions: 5000, spend: 29.99 }, { leads: 50, qualified: 40, attended: 20, won: 10 })]).suggested, 'insufficient_data')
  // Delivery is counted across variants, not demanded of each.
  assert.notEqual(assess([variant('A', { impressions: 600, spend: 20 }, { leads: 10, qualified: 6 }), variant('B', { impressions: 600, spend: 20 }, { leads: 10, qualified: 6 })]).reasons[0].includes('Investigate delivery'), true)
})

test('a handful of enquiries never produces "promising" or "validated"', () => {
  for (let leads = 0; leads < THRESHOLDS.min_leads_for_promising; leads++) {
    for (const spend of [40, 100, 149, 150, 2000]) {
      for (const design of ['observational', 'controlled'] as const) {
        // Every enquiry qualified, attended and accepted, long ago: as good as so few can look.
        const a = assess([variant('A', { impressions: 20_000, spend }, { leads, contacted: leads, qualified: leads, booked: leads, attended: leads, won: leads })], { design, daysSinceEnd: 365 })
        assert.ok(a.suggested === 'insufficient_data' || a.suggested === 'unsuccessful', `${leads} leads, ${spend} spent -> ${a.suggested}`)
        assert.equal(a.confidence, 'low')
        // "Unsuccessful" from a tiny sample only for meaningful spend with nothing at all to show for it.
        if (a.suggested === 'unsuccessful') assert.ok(leads === 0 && spend >= 150)
      }
    }
  }
  assert.equal(assess([variant('A', { impressions: 20_000, spend: 150 }, { leads: 0 })]).suggested, 'unsuccessful')
  assert.equal(assess([variant('A', { impressions: 20_000, spend: 149 }, { leads: 0 })]).suggested, 'insufficient_data')
})

test('an observational design carries its limitation on every path; a controlled one does not', () => {
  const cases: VariantFigures[][] = [
    [variant('A', { impressions: 100, spend: 1 }, { leads: 0 })],
    [variant('A', { impressions: 5000, spend: 200 }, { leads: 0 })],
    [variant('A', { impressions: 5000, spend: 60 }, { leads: 3, qualified: 3 })],
    [variant('A', { impressions: 5000, spend: 200 }, { leads: 20, qualified: 2 })],
    [variant('A', { impressions: 5000, spend: 200 }, { leads: 20, qualified: 12, attended: 8, won: 2 })],
    [variant('A', { impressions: 5000, spend: 200 }, { leads: 20, qualified: 12 })],
    [variant('A', { impressions: 5000, spend: 200 }, { leads: 9, qualified: 2 })],
    [variant('A', { impressions: 5000, spend: 200 }, null)],
  ]
  const seen = new Set<string>()
  for (const variants of cases) {
    const observational = assess(variants)
    seen.add(observational.suggested)
    assert.ok(observational.limitations.some((l) => l.startsWith('Observational:')), observational.suggested)
    assert.equal(observational.comparison, null)
    assert.ok(!assess(variants, { design: 'controlled' }).limitations.some((l) => l.startsWith('Observational:')))
  }
  // The cases above really do reach every outcome the function can suggest.
  assert.deepEqual([...seen].sort(), ['inconclusive', 'insufficient_data', 'promising', 'unsuccessful', 'validated'])
})

test('other limitations are recorded when they apply', () => {
  const v = [variant('A', { impressions: 5000, spend: 200 }, { leads: 20, qualified: 12 })]
  assert.ok(assess(v, { confounders: '  Budget doubled in week two ' }).limitations.includes('Recorded changes during the test: Budget doubled in week two'))
  assert.ok(assess(v, { daysSinceEnd: 29 }).limitations.some((l) => l.startsWith('Ended less than 30 days ago')))
  assert.ok(!assess(v, { daysSinceEnd: 30 }).limitations.some((l) => l.startsWith('Ended less than 30 days ago')))
  const missing = assess([variant('A', { impressions: 5000, spend: 200 }, { leads: 20, qualified: 12 }), variant('B', { impressions: 5000, spend: 200 }, null)], { design: 'controlled' })
  assert.ok(missing.limitations.some((l) => l.startsWith('CRM outcomes are missing')))
  assert.equal(missing.comparison, null)
})

test('a controlled test with enough data gets a comparison whose p-value matches a hand calculation', () => {
  // A: 60 of 100 qualified. B: 40 of 100. Pooled 0.5; SE = sqrt(0.5 x 0.5 x (1/100 + 1/100)) = 0.0707107;
  // z = 0.2 / 0.0707107 = 2.828427; two-sided p = 2 x (1 - Phi(2.828427)) = 0.004678.
  const raw = twoProportionTest(60, 100, 40, 100)!
  close(raw.z, 2.828427, 1e-5)
  close(raw.p, 0.004678, 5e-6)

  const a = variant('A', { impressions: 20_000, spend: 500 }, { leads: 100, qualified: 60 }, true)
  const b = variant('B', { impressions: 20_000, spend: 500 }, { leads: 100, qualified: 40 })
  const early = assess([a, b], { design: 'controlled', daysSinceEnd: 10 })
  assert.equal(early.suggested, 'promising')
  assert.equal(early.confidence, 'low')
  assert.ok(early.comparison)
  assert.equal(early.comparison!.metric, 'qualification rate')
  close(early.comparison!.a, 0.6)
  close(early.comparison!.b, 0.4)
  close(early.comparison!.z, raw.z)
  close(early.comparison!.p, raw.p)
  assert.match(early.comparison!.note, /unlikely to be chance alone/)
  // Even a clear difference is one test at one clinic, and the note says so.
  assert.match(early.comparison!.note, /One test, one clinic/)

  // The same figures observed rather than randomised: no comparison is offered at all.
  assert.equal(assess([a, b], { design: 'observational' }).comparison, null)

  // A difference chance alone produces: 52 of 100 against 48 of 100 (z = 0.566, p = 0.57).
  const flat = assess([variant('A', { impressions: 20_000, spend: 500 }, { leads: 100, qualified: 52 }), variant('B', { impressions: 20_000, spend: 500 }, { leads: 100, qualified: 48 })], { design: 'controlled' })
  close(flat.comparison!.p, 0.5716, 1e-3)
  assert.match(flat.comparison!.note, /within what chance alone produces/)

  // Too few per variant: no p-value rather than a misleading one, and the reason is given.
  const small = assess([variant('A', { impressions: 20_000, spend: 500 }, { leads: 20, qualified: 12 }), variant('B', { impressions: 20_000, spend: 500 }, { leads: 20, qualified: 8 })], { design: 'controlled' })
  assert.equal(small.comparison, null)
  assert.ok(small.limitations.some((l) => l.startsWith('Too few enquiries per variant')))
})

test('the significance test refuses small counts', () => {
  assert.equal(twoProportionTest(15, 29, 10, 100), null) // a group under 30
  assert.equal(twoProportionTest(15, 100, 10, 29), null)
  assert.equal(twoProportionTest(4, 100, 5, 100), null) // fewer than 10 successes in total
  assert.equal(twoProportionTest(97, 100, 94, 100), null) // fewer than 10 failures in total
  assert.equal(twoProportionTest(0, 0, 0, 0), null)
  const same = twoProportionTest(20, 100, 20, 100)!
  assert.equal(same.z, 0)
  close(same.p, 1, 1e-6)
  // The sign of z says which side is ahead; p does not depend on the order.
  const ab = twoProportionTest(60, 100, 40, 100)!
  const ba = twoProportionTest(40, 100, 60, 100)!
  close(ab.z, -ba.z)
  close(ab.p, ba.p)
  assert.ok(ab.p > 0 && ab.p < 1)
})

test('"validated" needs attended consultations, an accepted treatment AND time for outcomes to arrive', () => {
  const figures = { leads: 30, qualified: 18, booked: 12, attended: 6, won: 2 }
  const v = (o: Partial<Outcomes> = {}) => [variant('A', { impressions: 20_000, spend: 600 }, { ...figures, ...o })]
  assert.equal(assess(v(), { daysSinceEnd: 30 }).suggested, 'validated')
  assert.equal(assess(v(), { daysSinceEnd: 30 }).confidence, 'medium')
  // The same figures a day too early are promising, not validated.
  assert.equal(assess(v(), { daysSinceEnd: 29 }).suggested, 'promising')
  assert.equal(assess(v(), { daysSinceEnd: 0 }).suggested, 'promising')
  assert.equal(assess(v({ attended: 4 }), { daysSinceEnd: 90 }).suggested, 'promising')
  assert.equal(assess(v({ won: 0 }), { daysSinceEnd: 90 }).suggested, 'promising')

  // High confidence only for a controlled test whose difference is significant.
  const a = variant('A', { impressions: 20_000, spend: 500 }, { leads: 100, qualified: 60, attended: 10, won: 3 }, true)
  const b = variant('B', { impressions: 20_000, spend: 500 }, { leads: 100, qualified: 40, attended: 5, won: 1 })
  assert.deepEqual([assess([a, b], { design: 'controlled' }).suggested, assess([a, b], { design: 'controlled' }).confidence], ['validated', 'high'])
  assert.equal(assess([a, b], { design: 'observational' }).confidence, 'medium')
})

test('many enquiries that do not qualify are unsuccessful; a thin middle is inconclusive', () => {
  const poor = [variant('A', { impressions: 20_000, spend: 300 }, { leads: 20, qualified: 2, attended: 2, won: 2 })]
  assert.deepEqual([assess(poor).suggested, assess(poor).confidence], ['unsuccessful', 'low'])
  assert.equal(assess(poor, { design: 'controlled' }).confidence, 'medium')
  // Nine enquiries is under the quality floor: a low rate is not yet a verdict.
  const thin = assess([variant('A', { impressions: 20_000, spend: 300 }, { leads: 9, qualified: 2 })])
  assert.equal(thin.suggested, 'inconclusive')
  assert.equal(assess([variant('A', { impressions: 20_000, spend: 300 }, { leads: 9, qualified: 3 })]).suggested, 'promising')
})

const everyRecommendation = () => {
  const d = delivery({ impressions: 20_000, spend: 400 })
  return [
    ...recommend(delivery({ impressions: 500, spend: 400 }), outcomes({ leads: 20, qualified: 1 }), THRESHOLDS),
    ...recommend(d, outcomes({ leads: 20, qualified: 3 }), THRESHOLDS),
    ...recommend(d, outcomes({ leads: 20, qualified: 10, booked: 3 }), THRESHOLDS),
    ...recommend(d, outcomes({ leads: 20, qualified: 10, booked: 10, attended: 4 }), THRESHOLDS),
    ...recommend(d, outcomes({ leads: 20, qualified: 12, booked: 10, attended: 8, won: 1 }), THRESHOLDS),
    ...recommend(d, outcomes({ leads: 20, qualified: 12, booked: 10, attended: 8, won: 4 }), THRESHOLDS),
    ...recommend(d, outcomes({ leads: 0 }), THRESHOLDS),
  ]
}

test('each recommendation fires on the funnel it describes', () => {
  const d = delivery({ impressions: 20_000, spend: 400 })
  const titles = (o: Partial<Outcomes>, dd = d) => recommend(dd, outcomes(o), THRESHOLDS).map((r) => r.title)
  assert.deepEqual(titles({ leads: 20, qualified: 3 }), ['Cheap enquiries, poor quality'])
  assert.deepEqual(titles({ leads: 20, qualified: 10, booked: 3 }), ['Good enquiries, few bookings'])
  assert.deepEqual(titles({ leads: 20, qualified: 10, booked: 10, attended: 4 }), ['Bookings are not being attended'])
  assert.deepEqual(titles({ leads: 20, qualified: 12, booked: 10, attended: 8, won: 1 }), ['Consultations are not becoming treatments'])
  assert.deepEqual(titles({ leads: 20, qualified: 12, booked: 10, attended: 8, won: 4 }), ['Performing: test another execution of this concept'])
  assert.deepEqual(titles({ leads: 0 }), ['Meaningful spend, no enquiries'])
  // The earliest loss is the one named: poor quality AND few bookings is a quality problem.
  assert.deepEqual(titles({ leads: 20, qualified: 2, booked: 1 }), ['Cheap enquiries, poor quality'])
  // Under the quality floor nothing is said about quality or bookings.
  assert.deepEqual(titles({ leads: 9, qualified: 0, booked: 0 }), [])
  // Not enough spend for "no enquiries" to mean anything.
  assert.deepEqual(titles({ leads: 0 }, delivery({ impressions: 20_000, spend: 149 })), [])
  // No CRM outcomes at all: nothing is invented.
  assert.deepEqual(recommend(d, null, THRESHOLDS), [])
  // Every recommendation says what it rests on and what could go wrong.
  for (const r of everyRecommendation()) for (const key of ['title', 'reasoning', 'evidence', 'action', 'risk'] as const) assert.ok(r[key].trim().length > 10, `${r.title}.${key}`)
})

test('too little delivery is the only thing said about an ad nobody saw', () => {
  // Spend and outcomes that would trigger every other rule.
  const r = recommend(delivery({ impressions: 999, spend: 5000 }), outcomes({ leads: 20, qualified: 1, booked: 0 }), THRESHOLDS)
  assert.deepEqual(r.map((x) => x.title), ['Investigate delivery before judging'])
  assert.deepEqual(recommend(delivery({ impressions: 999, spend: 5000 }), outcomes({ leads: 0 }), THRESHOLDS).map((x) => x.title), ['Investigate delivery before judging'])
  assert.deepEqual(recommend(delivery({ impressions: 0 }), null, THRESHOLDS).map((x) => x.title), ['Investigate delivery before judging'])
})

test('no recommendation is a universal rule of thumb', () => {
  const all = everyRecommendation()
  assert.equal(new Set(all.map((r) => r.title)).size, 7)
  for (const r of all) {
    const prose = [r.title, r.reasoning, r.action, r.risk].join(' ')
    assert.doesNotMatch(prose, /\b\d+\s*(hours?|hrs?|days?)\b/i, r.title) // no "kill after 48 hours"
    assert.doesNotMatch(prose, /\d+\s?%/, r.title) // no "scale by 20%"
    assert.doesNotMatch(prose, /\bkill\b|\bscale (up|by)\b|\bdouble the budget\b/i, r.title)
  }
  // The same holds for what an assessment says.
  const said = [
    assess([variant('A', { impressions: 100, spend: 1 }, { leads: 0 })]),
    assess([variant('A', { impressions: 5000, spend: 200 }, { leads: 0 })]),
    assess([variant('A', { impressions: 5000, spend: 200 }, { leads: 20, qualified: 2 })]),
  ].flatMap((a) => a.reasons).join(' ')
  assert.doesNotMatch(said, /\bkill\b|\b\d+\s*hours?\b/i)
})

// ------------------------------------------------------------------- brief
const briefInput = (o: Partial<BriefInput> = {}): BriefInput => ({
  client: { name: 'SNAP Dental Care', brand: { tone: 'Calm and precise', colors: 'Navy, white', typography: 'Inter', logo_note: 'Top left, clear space', visual_style: 'Natural light', do_not: 'Stock smiles' }, profile: {}, approved_claims: 'Certified Invisalign provider.', prohibited_claims: 'Never mention competitors.' },
  treatmentName: 'Invisalign',
  angle: { code: 'INV-A04', title: 'Confidence at work', motivation: 'To smile freely in meetings', restrictions: 'Do not imply career success.' },
  concept: {
    code: 'INV-A04-C02', title: 'The meeting', idea: 'MASTER IDEA', visual: 'MASTER VISUAL', primary_text: 'MASTER PRIMARY', headline: 'MASTER HEADLINE', cta: 'Запазете консултация',
    restrictions: 'No before/after.', hypothesis: 'Confidence qualifies better.', production: 'Clinician photo.', landing: null,
  },
  hook: { text: 'Криете ли усмивката си?' },
  offer: null,
  persona: { title: 'Busy professional', body: 'Client-facing.' },
  motivation: { title: 'Confidence' },
  objection: { title: 'Visible braces', body: 'Worried about looks.' },
  awareness: 3, format: 'static_4x5', cta: '', visualDirection: 'Clean, lots of space', objective: 'Qualified consultations',
  ...o,
})

test('a brief carries the brand requirements, or says plainly that they are missing', () => {
  const b = buildBrief(briefInput())
  assert.equal(b.brand, ['Tone: Calm and precise', 'Colours: Navy, white', 'Typography: Inter', 'Logo: Top left, clear space', 'Visual style: Natural light', 'Avoid: Stock smiles'].join('\n'))
  assert.equal(b.client, 'SNAP Dental Care')
  assert.equal(b.treatment, 'Invisalign')
  assert.equal(b.format, 'Static image 4:5 (feed)')
  assert.equal(b.awareness, '3. Solution aware')
  assert.equal(b.approved_claims, 'Certified Invisalign provider.')
  assert.match(b.angle, /^INV-A04 — Confidence at work\nMotivation: To smile freely in meetings$/)
  assert.equal(b.hook, 'Криете ли усмивката си?')
  assert.equal(b.cta, 'Запазете консултация') // the concept's, when the studio chose none

  const bare = buildBrief(briefInput({ client: { name: 'New Clinic', brand: {}, profile: {}, approved_claims: '', prohibited_claims: '' } }))
  assert.match(bare.brand, /Brand profile is incomplete/)
  assert.match(bare.approved_claims, /None recorded/)
  // A hook typed in the studio replaces the library one; blank does not.
  assert.equal(buildBrief(briefInput({ hookText: '  Нов хук  ' })).hook, 'Нов хук')
  assert.equal(buildBrief(briefInput({ hookText: '   ' })).hook, 'Криете ли усмивката си?')
})

test('a client override replaces master wording in the brief, field by field', () => {
  const master = buildBrief(briefInput())
  assert.match(master.concept, /MASTER IDEA/)
  assert.match(master.visual, /MASTER VISUAL/)
  assert.match(master.copy, /MASTER PRIMARY/)
  assert.match(master.copy, /Headline: MASTER HEADLINE/)
  assert.equal(master.core_message, 'MASTER HEADLINE')

  const own = buildBrief(briefInput({ overrides: { idea: 'CLIENT IDEA', visual: 'CLIENT VISUAL', primary_text: 'CLIENT PRIMARY', headline: 'CLIENT HEADLINE' } }))
  assert.match(own.concept, /CLIENT IDEA/)
  assert.match(own.visual, /CLIENT VISUAL/)
  assert.match(own.copy, /CLIENT PRIMARY/)
  assert.match(own.copy, /Headline: CLIENT HEADLINE/)
  // The client's headline is the client's core message too: the master one appears nowhere.
  assert.equal(own.core_message, 'CLIENT HEADLINE')
  assert.doesNotMatch(Object.values(own).join('\n'), /MASTER (IDEA|VISUAL|PRIMARY|HEADLINE)/)
  // One field overridden leaves the others as the master has them.
  const one = buildBrief(briefInput({ overrides: { idea: 'CLIENT IDEA' } }))
  assert.match(one.concept, /CLIENT IDEA/)
  assert.match(one.visual, /MASTER VISUAL/)
  assert.equal(buildBrief(briefInput({ overrides: { core_message: 'CLIENT CORE', headline: 'CLIENT HEADLINE' } })).core_message, 'CLIENT CORE')
  // The studio's visual direction is added to the concept's, not put in its place.
  assert.match(master.visual, /^Clean, lots of space\nMASTER VISUAL$/)
})

test('the standing prohibitions are in every brief, whatever the client or concept says', () => {
  const standing = ['No guaranteed outcomes or timelines.', 'No fabricated testimonials', 'No false urgency or scarcity.', 'AI-generated people are never presented as real patients.', 'A treatment simulation is never presented as the result']
  const full = buildBrief(briefInput())
  for (const line of standing) assert.ok(full.prohibited_claims.includes(line), line)
  // The client's, the angle's and the concept's own restrictions come with them.
  assert.ok(full.prohibited_claims.includes('Never mention competitors.'))
  assert.ok(full.prohibited_claims.includes('Do not imply career success.'))
  assert.ok(full.prohibited_claims.includes('No before/after.'))

  const empty = buildBrief(briefInput({
    client: { name: 'X', brand: {}, profile: {}, approved_claims: '', prohibited_claims: '' }, angle: null,
    concept: { ...briefInput().concept, restrictions: null }, hook: null, persona: null, motivation: null, objection: null, awareness: null,
  }))
  for (const line of standing) assert.ok(empty.prohibited_claims.includes(line), line)
  // And they reach the production prompt.
  assert.ok(productionPrompt(empty, 'static_4x5').includes('No guaranteed outcomes or timelines.'))
})

test('without an offer the brief says so and forbids inventing one', () => {
  const none = buildBrief(briefInput())
  assert.match(none.offer, /^No offer selected\./)
  assert.match(none.offer, /Do not state price, financing or a promotion/)
  const withOffer = buildBrief(briefInput({ offer: { title: 'Free scan consultation', version: 2, body: { includes: '3D scan and plan', pricing: '', first_step: 'Book online' } } }))
  assert.equal(withOffer.offer, 'Free scan consultation (v2)\nWhat the consultation includes: 3D scan and plan\nHow easy the first step is: Book online')
  assert.doesNotMatch(withOffer.offer, /No offer selected/)
})

test('the production prompt states the aspect ratio of its format', () => {
  const b = buildBrief(briefInput())
  const first = (format: string) => productionPrompt({ ...b, format }, format).split('\n')[1]
  assert.match(first('static_1x1'), /\(1:1\)$/)
  assert.match(first('static_4x5'), /\(4:5\)$/)
  for (const video of ['video_9x16', 'doctor_video', 'ugc_video', 'animated_type', 'clinic_footage']) {
    assert.match(first(video), /\(9:16\)\. Captions burned in/, video)
  }
  for (const still of ['educational_graphic', 'product_visual', 'lifestyle', 'carousel', 'something_unknown']) {
    assert.match(first(still), /\(4:5\)$/, still)
  }
  const prompt = productionPrompt(b, 'static_4x5')
  assert.match(prompt, /^# SNAP Dental Care — Invisalign\n/)
  assert.match(prompt, /## Hook \(on-screen, Bulgarian, exactly as written\)\nКриете ли усмивката си\?/)
  assert.match(prompt, /## Brand requirements\nTone: Calm and precise/)
  // An empty section is left out rather than printed as a bare heading.
  assert.doesNotMatch(productionPrompt({ ...b, persona: '  ' }, 'static_4x5'), /## Audience/)
})

test('only a UGC-style video carries the line that the person shown is not a patient', () => {
  const b = buildBrief(briefInput())
  const line = /actor or an AI-generated presenter and must not be presented as a real patient or as giving a testimonial/
  assert.match(productionPrompt(b, 'ugc_video'), line)
  for (const format of ['static_4x5', 'static_1x1', 'video_9x16', 'doctor_video', 'carousel']) assert.doesNotMatch(productionPrompt(b, format), line, format)
})

test('an approved alternative standard replaces the built-in one, entirely', () => {
  const b = buildBrief(briefInput())
  const builtIn = productionPrompt(b, 'static_4x5')
  assert.ok(builtIn.endsWith(`## Production standard\n${PRODUCTION_STANDARD}`))
  const alternative = productionPrompt(b, 'static_4x5', 'ALTERNATIVE STANDARD\nOne idea only.')
  assert.ok(alternative.endsWith('## Production standard\nALTERNATIVE STANDARD\nOne idea only.'))
  assert.ok(!alternative.includes(PRODUCTION_STANDARD.split('\n')[0]))
  // Everything above the standard is the same brief.
  assert.equal(alternative.split('## Production standard')[0], builtIn.split('## Production standard')[0])
})

test('the copy scan flags each kind of risky wording, in Bulgarian and in English', () => {
  const cases: [string, string[]][] = [
    ['Possible guarantee', ['Гаранция за резултат', 'Гарантираме красива усмивка', 'Гарантиран резултат', 'Results guaranteed', '100% успех']],
    ['Possible false urgency or scarcity', ['Само днес', 'Последни места за ноември', 'Ограничен брой консултации', 'Only today', 'Last spots available', 'limited spots']],
    ['Superlative that needs substantiation', ['Най-добрата клиника в София', 'Номер 1 в България', 'The best clinic in Sofia', 'Number one in Bulgaria', 'Sofia\'s #1 clinic']],
    ['Absolute comfort claim', ['Безболезнено лечение', 'Лечение без болка', 'Painless treatment', 'A pain-free visit']],
    ['Addresses the viewer\'s own appearance or condition', ['Твоите криви зъби', 'Вашите жълти зъби', 'Fix your crooked teeth']],
    ['Absolute outcome wording', ['Усмивка завинаги', 'Перфектна усмивка', 'A perfect smile', 'Straight teeth forever']],
    ['Testimonial: must be real and authorised', ['Пациентка сподели', 'Пациентът каза', 'Вижте отзив', 'Read a testimonial']],
    ['Financing claim: must be verified with the clinic', ['На лизинг', 'Месечни вноски', 'Разсрочено плащане', '0% лихва', '0 % оскъпяване', 'Financing available', 'Pay by instalment', 'Monthly installments']],
    ['Stated duration: must not read as a promise', ['Резултат за 6 месеца', 'След 12 седмици', 'Само 30 дни', 'In 6 months', 'After 2 weeks']],
  ]
  for (const [label, samples] of cases) for (const text of samples) assert.ok(scanCopy(text).includes(label), `"${text}" should be flagged: ${label}`)
  // One line can raise several, each once.
  const many = scanCopy('Гарантираме перфектна усмивка за 6 месеца. Гаранция!')
  assert.deepEqual(many.sort(), ['Absolute outcome wording', 'Possible guarantee', 'Stated duration: must not read as a promise'])
})

test('the copy scan is quiet on clean copy, and "100%" is not mistaken for 0% finance', () => {
  for (const clean of [
    'Запазете консултация и научете какви са възможностите за подравняване.',
    'Разговор с лекуващия лекар за това какво е подходящо за вас.',
    'Book a consultation and find out which options suit you.',
    'Усмихвайте се спокойно на всяка среща.',
    '',
  ]) assert.deepEqual(scanCopy(clean), [], clean)
  assert.deepEqual(scanCopy('100% дигитално планиране'), ['Possible guarantee'])
  // A protected title is not clean copy: it is a reminder, and only that (see marketing-terminology.test.mts).
  assert.equal(scanCopy('Разговор с ортодонт за това какво е подходящо за вас.').length, 1)
  assert.ok(!scanCopy('Над 50% от пациентите избират сутрешен час').includes('Financing claim: must be verified with the clinic'))
})

const SUBJECT: DiversitySubject = {
  id: 'a', label: 'The meeting / static', motivation: 'confidence', persona: 'professional', awareness: [2, 3],
  message: 'smile freely during every important meeting', offer: 'free consultation', hook: 'still hiding your smile during meetings',
  visual: 'office natural light candid portrait', format: 'static_4x5',
}

test('diversity: the same thing is a duplicate, a new format is a variation, a new motivation and message is distinct', () => {
  const duplicate = diversity({ ...SUBJECT, label: 'proposed' }, [SUBJECT])
  assert.equal(duplicate.verdict, 'duplicate')
  assert.equal(duplicate.findings[0].overlap, 1)
  assert.deepEqual(duplicate.findings[0].different, [])
  assert.equal(duplicate.findings[0].againstId, 'a')
  assert.match(duplicate.summary, /Same in every compared dimension as "The meeting \/ static"/)

  // Only the format and the look change: the idea is the one already running.
  const variation = diversity({ ...SUBJECT, label: 'proposed', format: 'video_9x16', visual: 'bold kinetic typography animated colours' }, [SUBJECT])
  assert.equal(variation.verdict, 'variation')
  assert.deepEqual(variation.findings[0].different.sort(), ['format', 'visual approach'])
  assert.match(variation.summary, /variation of an existing idea, not new strategic diversity/)
  assert.equal(diversity({ ...SUBJECT, format: 'carousel' }, [SUBJECT]).verdict, 'variation')

  // A different reason to act, for a different person, said differently.
  const distinct = diversity({ ...SUBJECT, label: 'proposed', motivation: 'affordability', persona: 'parent', message: 'spread the cost across monthly payments', hook: 'what does treatment cost each month' }, [SUBJECT])
  assert.equal(distinct.verdict, 'distinct')
  for (const d of ['motivation', 'persona', 'message', 'hook']) assert.ok(distinct.findings[0].different.includes(d), d)
  assert.match(distinct.summary, /differs in/)

  // Almost nothing in common.
  const far = diversity({ label: 'p', motivation: 'speed', persona: 'student', awareness: 5, message: 'start treatment before graduation', format: 'ugc_video' }, [SUBJECT])
  assert.equal(far.verdict, 'distinct')
  assert.equal(far.findings[0].overlap, 0)
})

test('diversity: the closest existing creative decides, and with nothing to compare there is nothing to say', () => {
  const empty = diversity(SUBJECT, [])
  assert.deepEqual(empty, { findings: [], verdict: 'distinct', summary: 'Nothing to compare with yet.' })

  const other: DiversitySubject = { id: 'b', label: 'Per month', motivation: 'affordability', persona: 'parent', awareness: [5], message: 'monthly payments explained simply', format: 'static_1x1' }
  const result = diversity({ ...SUBJECT, label: 'proposed' }, [other, SUBJECT])
  assert.equal(result.findings[0].against, 'The meeting / static')
  assert.equal(result.verdict, 'duplicate')
  assert.ok(result.findings[0].overlap > result.findings[1].overlap)
  // Dimensions one side lacks are not compared, and no more than five findings are returned.
  const sparse = diversity({ label: 'p', motivation: 'confidence' }, [SUBJECT])
  assert.deepEqual(sparse.findings[0].same, ['motivation'])
  assert.deepEqual(sparse.findings[0].different, [])
  assert.equal(diversity(SUBJECT, Array.from({ length: 9 }, (_, i) => ({ ...other, id: String(i) }))).findings.length, 5)
})

// ------------------------------------------------------------------ naming
test('a creative name round-trips through its parts', () => {
  const name = 'CA_SNAP_INV_A04_C02_H03_STATIC45_V01'
  const parts = parseCreativeName(name)
  assert.deepEqual(parts, { agency: 'CA', client: 'SNAP', treatment: 'INV', angle: 'A04', concept: 'C02', hook: 'H03', format: 'static_4x5', version: 1 })
  assert.equal(creativeName(parts!), name)
  assert.equal(creativeName({ agency: 'ca', client: 'snap', treatment: 'inv', angle: 'a04', concept: 'c02', hook: 'h03', format: 'static_4x5', version: 1 }), name)
  // Case and surrounding space do not matter when reading one back.
  assert.deepEqual(parseCreativeName('  ca_snap_inv_a04_c02_h03_static45_v01 '), parts)
  // Every format has a token that survives the trip.
  for (const format of ['static_4x5', 'static_1x1', 'video_9x16', 'doctor_video', 'ugc_video', 'educational_graphic', 'product_visual', 'animated_type', 'clinic_footage', 'lifestyle', 'carousel']) {
    const made = creativeName({ agency: 'CA', client: 'SNAP', treatment: 'INV', angle: 'A01', concept: 'C01', hook: 'H01', format, version: 12 })
    assert.deepEqual(parseCreativeName(made), { agency: 'CA', client: 'SNAP', treatment: 'INV', angle: 'A01', concept: 'C01', hook: 'H01', format, version: 12 }, format)
  }
})

test('a name with parts missing still parses, and says which are missing', () => {
  const noHook = creativeName({ agency: 'CA', client: 'SNAP', treatment: 'INV', angle: 'A04', concept: 'C02', hook: null, format: 'video_9x16', version: 2 })
  assert.equal(noHook, 'CA_SNAP_INV_A04_C02_VIDEO916_V02')
  assert.deepEqual(parseCreativeName(noHook), { agency: 'CA', client: 'SNAP', treatment: 'INV', angle: 'A04', concept: 'C02', hook: null, format: 'video_9x16', version: 2 })

  // A format we have no token for is kept in the name and read back as "no known format".
  const unknown = creativeName({ agency: 'CA', client: 'SNAP', treatment: 'INV', angle: 'A04', concept: 'C02', hook: 'H01', format: 'bill-board', version: 1 })
  assert.equal(unknown, 'CA_SNAP_INV_A04_C02_H01_BILLBOARD_V01')
  assert.equal(parseCreativeName(unknown)!.format, null)
  assert.equal(parseCreativeName(unknown)!.concept, 'C02')

  assert.deepEqual(parseCreativeName('CA_SNAP_INV'), { agency: 'CA', client: 'SNAP', treatment: 'INV', angle: null, concept: null, hook: null, format: null, version: null })
  assert.equal(creativeName({ agency: 'CA', client: 'SNAP', treatment: 'INV' }), 'CA_SNAP_INV')
})

test('text that is not one of our names parses to null', () => {
  for (const text of ['', 'Summer promo video', 'Invisalign - Sofia - video 2', 'CA_SNAP', 'promo_final', 'TOOLONGAGENCY_SNAP_INV_A01', 'CA_CLIENTNAMETOOLONG_INV', 'CA_SN AP_INV_A01_C01', 'Кампания_Ноември_Видео']) {
    assert.equal(parseCreativeName(text), null, text)
  }
})

test('the next short code, and the recommended campaign and ad set names', () => {
  assert.equal(nextShort('C', ['C01', 'C07', 'C03']), 'C08')
  assert.equal(nextShort('A', []), 'A01')
  assert.equal(nextShort('H', ['H09']), 'H10')
  assert.equal(nextShort('C', ['C99']), 'C100')
  assert.equal(shortOf('INV-A04'), 'A04')
  assert.equal(shortOf('INV-A04-C02'), 'C02')
  assert.equal(shortOf('C02'), 'C02')
  assert.equal(campaignName('ca', 'snap', 'inv', 'Leads', 'Sofia'), 'CA_SNAP_INV_LEADS_SOFIA')
  assert.equal(campaignName('CA', 'SNAP', 'INV', 'lead-gen'), 'CA_SNAP_INV_LEADGEN')
  assert.equal(adSetName('CA', 'SNAP', 'INV'), 'CA_SNAP_INV_BROAD')
  assert.equal(adSetName('CA', 'SNAP', 'INV', 'Parents 30-45', 'Sofia +25km'), 'CA_SNAP_INV_PARENTS3045_SOFIA25KM')
})

// --------------------------------------------------------------------- csv
test('CSV: quoted fields, embedded separators, quotes and newlines, CRLF', () => {
  const text = 'Ad name,Note,Spend\r\n"Smile, freely","He said ""wow""",12.50\r\n"Two\nlines","  kept  ",3\r\n\r\n,,\r\nlast,row,1'
  assert.deepEqual(parseCsv(text), [
    ['Ad name', 'Note', 'Spend'],
    ['Smile, freely', 'He said "wow"', '12.50'],
    ['Two\nlines', '  kept  ', '3'],
    ['last', 'row', '1'],
  ])
  assert.deepEqual(parseCsv('a,b\nc,d\n'), [['a', 'b'], ['c', 'd']])
  assert.deepEqual(parseCsv('a,b\rc,d'), [['a', 'b'], ['c', 'd']])
  assert.deepEqual(parseCsv(''), [])
  assert.deepEqual(parseCsv('a,,c'), [['a', '', 'c']])
})

test('CSV: a byte-order mark is dropped and a semicolon file is read as one', () => {
  const bom = parseCsv('﻿Day,Spend\n2026-11-01,5')
  assert.equal(bom[0][0], 'Day')
  assert.equal(bom[0][0].length, 3)
  // A Bulgarian-locale export: semicolons between cells, commas inside the numbers.
  assert.deepEqual(parseCsv('﻿Ден;Кампания;Разход\r\n01.11.2026;"Имплант; София";12,50\r\n'), [['Ден', 'Кампания', 'Разход'], ['01.11.2026', 'Имплант; София', '12,50']])
})

test('CSV out: cells a spreadsheet would run as a formula are made inert', () => {
  assert.equal(toCsv([['=SUM(A1:A9)', '+359888', '-cmd|x', '@import', '\tx']]), '\'=SUM(A1:A9),\'+359888,\'-cmd|x,\'@import,\'\tx\r\n')
  assert.equal(toCsv([['plain', 'a,b', 'say "hi"', 'two\nlines', null, undefined, 5, 0]]), 'plain,"a,b","say ""hi""","two\nlines",,,5,0\r\n')
  // A neutralised cell that also needs quoting gets both.
  assert.equal(toCsv([['=HYPERLINK("http://x","y")']]), '"\'=HYPERLINK(""http://x"",""y"")"\r\n')
  // A negative NUMBER is a figure, not a formula; the same characters typed as text are still neutralised.
  assert.equal(toCsv([[-5, -1234.5, '-5']]), '-5,-1234.5,\'-5\r\n')
  // What is written can be read back.
  const rows = [['Ad', 'Spend'], ['Smile, "freely"', '12.5'], ['Two\nlines', '3']]
  assert.deepEqual(parseCsv(toCsv(rows)), rows)
})

const EN_HEADER = ['Reporting starts', 'Campaign name', 'Campaign ID', 'Ad set name', 'Ad name', 'Ad ID', 'Amount spent (EUR)', 'Impressions', 'Reach', 'Link clicks', 'Landing page views', 'Leads']
const ALL_FIELDS = { day: 0, campaign: 1, campaign_id: 2, adset: 3, ad: 4, ad_id: 5, spend: 6, impressions: 7, reach: 8, clicks: 9, landing_views: 10, platform_leads: 11 }

test('column mapping is guessed from Ads Manager headers, English and Bulgarian', () => {
  assert.deepEqual(guessMapping(EN_HEADER), ALL_FIELDS)
  assert.deepEqual(guessMapping(['Ден', 'Име на кампанията', 'Ид на кампанията', 'Рекламен комплект', 'Име на рекламата', 'Ид на рекламата', 'Похарчена сума (BGN)', 'Импресии', 'Обхват', 'Кликвания върху връзка', 'Преглеждания на целевата страница', 'Резултати']), ALL_FIELDS)
  // Case, spacing and our own shorter sheet headers.
  assert.deepEqual(guessMapping([' DATE ', 'campaign', 'AD', 'Spend', 'IMPRESSIONS', 'Clicks (all)']), { day: 0, campaign: 1, ad: 2, spend: 3, impressions: 4, clicks: 5 })
  assert.deepEqual(guessMapping(['Дата', 'Кампания', 'Реклама', 'Разход', 'Импресии']), { day: 0, campaign: 1, ad: 2, spend: 3, impressions: 4 })
  // Two columns that could both be the same field: the first is taken and the second is not silently used for something else.
  assert.deepEqual(guessMapping(['Day', 'Date', 'Spend']), { day: 0, spend: 2 })
  // Columns nobody recognises are left unmapped rather than guessed.
  assert.deepEqual(guessMapping(['Frequency', 'CPM (cost per 1,000 impressions)', 'Quality ranking']), {})
})

const SHEET = ['Day', 'Campaign name', 'Ad name', 'Amount spent', 'Impressions', 'Link clicks', 'Reach', 'Landing page views', 'Leads']
const plan = (...rows: string[][]) => planPerformanceImport([SHEET, ...rows], guessMapping(SHEET))

test('import plan: European and US number formats and currency marks are read as the same figures', () => {
  const p = plan(
    ['2026-11-01', 'Camp', 'EU', '1.234,56 лв.', '12.345', '1.234', '9.876', '321', '7'],
    ['2026-11-01', 'Camp', 'US', '$1,234.56', '12,345', '1,234', '9,876', '321', '7'],
    ['2026-11-01', 'Camp', 'EU small', '€ 12,50', '900', '45', '', '', ''],
    ['2026-11-01', 'Camp', 'US small', '12.50 EUR', '900', '45', '-', '', ''],
    ['2026-11-01', 'Camp', 'Millions', '1.234.567,89', '1.234.567', '1,234,567', '', '', ''],
    ['2026-11-01', 'Camp', 'Fractions', '0,5', '1000', '0', '', '', ''],
    ['2026-11-01', 'Camp', 'BGN', 'BGN 99', '1000', '10', '', '', ''],
  )
  assert.deepEqual(p.errors, [])
  assert.deepEqual(p.missing, [])
  const by = Object.fromEntries(p.rows.map((r) => [r.ad, r]))
  for (const name of ['EU', 'US']) {
    assert.deepEqual([by[name].spend, by[name].impressions, by[name].clicks, by[name].reach, by[name].landingViews, by[name].platformLeads], [1234.56, 12_345, 1_234, 9_876, 321, 7], name)
  }
  for (const name of ['EU small', 'US small']) {
    assert.deepEqual([by[name].spend, by[name].impressions, by[name].clicks], [12.5, 900, 45], name)
    // An empty optional cell, or a dash, is "not reported", not zero.
    assert.deepEqual([by[name].reach, by[name].landingViews, by[name].platformLeads], [null, null, null], name)
  }
  assert.deepEqual([by.Millions.spend, by.Millions.impressions, by.Millions.clicks], [1_234_567.89, 1_234_567, 1_234_567])
  assert.equal(by.Fractions.spend, 0.5)
  assert.equal(by.BGN.spend, 99)
})

test('import plan: dates in ISO and dd.mm.yyyy, and a date that does not exist is refused', () => {
  const p = plan(
    ['2026-11-05', 'Camp', 'A', '1', '100', '1', '', '', ''],
    ['05.11.2026', 'Camp', 'B', '1', '100', '1', '', '', ''],
    ['5.11.2026', 'Camp', 'C', '1', '100', '1', '', '', ''],
    ['05/11/2026', 'Camp', 'D', '1', '100', '1', '', '', ''],
    ['2026-11-05T00:00:00+02:00', 'Camp', 'E', '1', '100', '1', '', '', ''],
    ['31.02.2026', 'Camp', 'F', '1', '100', '1', '', '', ''],
    ['2026-02-30', 'Camp', 'G', '1', '100', '1', '', '', ''],
    ['2026-13-01', 'Camp', 'H', '1', '100', '1', '', '', ''],
    ['yesterday', 'Camp', 'I', '1', '100', '1', '', '', ''],
    ['', 'Camp', 'J', '1', '100', '1', '', '', ''],
    ['29.02.2028', 'Camp', 'K', '1', '100', '1', '', '', ''],
  )
  assert.deepEqual(p.rows.map((r) => [r.ad, r.day]), [['A', '2026-11-05'], ['B', '2026-11-05'], ['C', '2026-11-05'], ['D', '2026-11-05'], ['E', '2026-11-05'], ['K', '2028-02-29']])
  // The line number is the line in the file, header included, so a person can find it.
  assert.deepEqual(p.errors, [
    { line: 7, message: 'Date not understood: "31.02.2026"' },
    { line: 8, message: 'Date not understood: "2026-02-30"' },
    { line: 9, message: 'Date not understood: "2026-13-01"' },
    { line: 10, message: 'Date not understood: "yesterday"' },
    { line: 11, message: 'Date not understood: ""' },
  ])
})

test('import plan: negative and unreadable figures are refused row by row, and the rest is kept', () => {
  const p = plan(
    ['2026-11-01', 'Camp', 'Good', '10', '1000', '10', '', '', ''],
    ['2026-11-01', 'Camp', 'Negative spend', '-5', '1000', '10', '', '', ''],
    ['2026-11-01', 'Camp', 'Negative clicks', '5', '1000', '-1', '', '', ''],
    ['2026-11-01', 'Camp', 'Negative optional', '5', '1000', '1', '-3', '', ''],
    ['2026-11-01', 'Camp', 'Words', 'ten', '1000', '10', '', '', ''],
    ['2026-11-01', 'Camp', 'Words optional', '5', '1000', '10', '', 'n/a', ''],
    ['2026-11-01', 'Camp', 'Blank figures', '', '', '', '', '', ''],
  )
  assert.deepEqual(p.rows.map((r) => r.ad), ['Good', 'Blank figures'])
  assert.deepEqual(p.errors, [
    { line: 3, message: 'Negative figure' },
    { line: 4, message: 'Negative figure' },
    { line: 5, message: 'Negative figure' },
    { line: 6, message: 'A number could not be read' },
    { line: 7, message: 'A number could not be read' },
  ])
  assert.deepEqual([p.rows[1].spend, p.rows[1].impressions, p.rows[1].clicks], [0, 0, 0])
  for (const r of p.rows) for (const v of [r.spend, r.impressions, r.clicks]) assert.ok(Number.isFinite(v) && v >= 0)
})

test('import plan: missing required columns stop the import before any row is read', () => {
  const table = [SHEET, ['2026-11-01', 'Camp', 'Ad', '10', '1000', '10', '', '', '']]
  const full = guessMapping(SHEET)
  for (const field of ['day', 'spend', 'impressions'] as const) {
    const mapping = { ...full }
    delete mapping[field]
    const p = planPerformanceImport(table, mapping)
    assert.deepEqual(p.missing, [field])
    assert.deepEqual(p.rows, [])
  }
  // Neither a campaign nor an ad column: there is nothing to attach a figure to.
  assert.deepEqual(planPerformanceImport(table, { day: 0, spend: 3, impressions: 4 }).missing, ['campaign'])
  assert.deepEqual(planPerformanceImport(table, {}).missing, ['day', 'spend', 'impressions', 'campaign'])
  // Any one of the four identifying columns is enough.
  assert.equal(planPerformanceImport(table, { day: 0, spend: 3, impressions: 4, ad: 2 }).rows.length, 1)
  assert.equal(planPerformanceImport(table, { day: 0, spend: 3, impressions: 4, campaign: 1 }).rows.length, 1)
  // Clicks are optional and default to zero.
  assert.equal(planPerformanceImport(table, { day: 0, spend: 3, impressions: 4, campaign: 1 }).rows[0].clicks, 0)
})

test('import plan: a repeated ad and day within a file is counted, and the last row wins', () => {
  const p = plan(
    ['2026-11-01', 'Camp', 'Ad 1', '10', '1000', '10', '', '', ''],
    ['2026-11-02', 'Camp', 'Ad 1', '20', '2000', '20', '', '', ''],
    ['01.11.2026', 'Camp', 'Ad 1', '15', '1500', '15', '', '', ''], // the same day as line 2, written differently
    ['2026-11-01', 'Camp', 'Ad 2', '7', '700', '7', '', '', ''],
    ['2026-11-01', 'Other', 'Ad 1', '9', '900', '9', '', '', ''], // same ad name in another campaign is another ad
    ['2026-11-01', 'Camp', 'Ad 1', '11', '1100', '11', '', '', ''],
  )
  assert.equal(p.duplicates, 2)
  assert.equal(p.rows.length, 4)
  const first = p.rows.find((r) => r.ad === 'Ad 1' && r.campaign === 'Camp' && r.day === '2026-11-01')!
  assert.deepEqual([first.spend, first.impressions, first.line], [11, 1100, 7])
  assert.equal(p.rows.reduce((n, r) => n + r.spend, 0), 11 + 20 + 7 + 9)
})

test('import plan: a row that names no campaign and no ad is refused', () => {
  const p = plan(
    ['2026-11-01', '', '', '10', '1000', '10', '', '', ''],
    ['2026-11-01', '   ', '  ', '10', '1000', '10', '', '', ''],
    ['2026-11-01', 'Camp', '', '10', '1000', '10', '', '', ''],
    ['2026-11-01', '', 'Ad only', '10', '1000', '10', '', '', ''],
  )
  assert.deepEqual(p.errors, [{ line: 2, message: 'No campaign or ad on this row' }, { line: 3, message: 'No campaign or ad on this row' }])
  assert.deepEqual(p.rows.map((r) => [r.campaign, r.ad]), [['Camp', null], [null, 'Ad only']])
  // A file with only a header plans nothing and complains about nothing.
  assert.deepEqual(plan(), { rows: [], errors: [], duplicates: 0, missing: [] })
})
