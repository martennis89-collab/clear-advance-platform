import { div } from './metrics'

/**
 * The commercial economics calculator: what a budget should produce if the
 * funnel behaves as assumed. Every output is a FORECAST from the inputs and is
 * labelled as one wherever it is shown; nothing here is a result.
 *
 * Contracted and collected revenue are different numbers. Advertising spend
 * and total marketing cost are different numbers. Both pairs stay apart.
 */

export interface EconomicsInputs {
  adBudget: number
  retainer: number
  feePerBooking: number
  otherFees: number
  costPerLead: number
  contactRate: number
  qualificationRate: number
  bookingRate: number
  attendanceRate: number
  acceptanceRate: number
  avgTreatmentValue: number
  /** Share of treatment value left after the clinic's own cost of delivering it. */
  contributionMargin: number
  /** Share of contracted value expected to be collected in the period modelled. */
  collectionRate: number
  otherCosts: number
}

export interface EconomicsOutputs {
  leads: number
  contacted: number
  qualified: number
  bookings: number
  attended: number
  starts: number
  agencyFees: number
  totalMarketingCost: number
  adCostPerStart: number | null
  totalCostPerStart: number | null
  contractedRevenue: number
  collectedRevenue: number
  treatmentContribution: number
  contributionAfterMarketing: number
  /** The most that can be spent in total to win one treatment without losing money on it. */
  breakEvenCostPerStart: number
  /** Treatments needed for contribution to cover the marketing cost. */
  breakEvenStarts: number | null
  /** The enquiry-to-treatment rate at which this budget breaks even. */
  breakEvenLeadToStart: number | null
}

export const DEFAULT_INPUTS: EconomicsInputs = {
  adBudget: 500, retainer: 0, feePerBooking: 0, otherFees: 0, costPerLead: 10,
  contactRate: 0.8, qualificationRate: 0.5, bookingRate: 0.3, attendanceRate: 0.7, acceptanceRate: 0.35,
  avgTreatmentValue: 3000, contributionMargin: 0.5, collectionRate: 1, otherCosts: 0,
}

const clampRate = (x: number): number => (Number.isFinite(x) ? Math.min(Math.max(x, 0), 1) : 0)
const nonNegative = (x: number): number => (Number.isFinite(x) && x > 0 ? x : 0)

/**
 * Rates are each a share of ENQUIRIES for contact, qualification and booking
 * (as the performance screens define them), then attendance is a share of
 * bookings and acceptance a share of attended consultations.
 */
export function economics(raw: EconomicsInputs): EconomicsOutputs {
  const i: EconomicsInputs = {
    ...raw,
    adBudget: nonNegative(raw.adBudget), retainer: nonNegative(raw.retainer), feePerBooking: nonNegative(raw.feePerBooking),
    otherFees: nonNegative(raw.otherFees), costPerLead: nonNegative(raw.costPerLead), avgTreatmentValue: nonNegative(raw.avgTreatmentValue),
    otherCosts: nonNegative(raw.otherCosts),
    contactRate: clampRate(raw.contactRate), qualificationRate: clampRate(raw.qualificationRate), bookingRate: clampRate(raw.bookingRate),
    attendanceRate: clampRate(raw.attendanceRate), acceptanceRate: clampRate(raw.acceptanceRate),
    contributionMargin: clampRate(raw.contributionMargin), collectionRate: clampRate(raw.collectionRate),
  }
  const leads = i.costPerLead > 0 ? i.adBudget / i.costPerLead : 0
  const contacted = leads * i.contactRate
  const qualified = leads * i.qualificationRate
  const bookings = leads * i.bookingRate
  const attended = bookings * i.attendanceRate
  const starts = attended * i.acceptanceRate

  const agencyFees = i.retainer + i.otherFees + i.feePerBooking * bookings
  const totalMarketingCost = i.adBudget + agencyFees + i.otherCosts
  const contractedRevenue = starts * i.avgTreatmentValue
  const treatmentContribution = contractedRevenue * i.contributionMargin
  const contributionPerStart = i.avgTreatmentValue * i.contributionMargin

  // Fees per booking scale with volume, so break-even is solved rather than read off.
  const fixed = i.adBudget + i.retainer + i.otherFees + i.otherCosts
  const startsPerBooking = i.attendanceRate * i.acceptanceRate
  const netPerStart = startsPerBooking > 0 ? contributionPerStart - i.feePerBooking / startsPerBooking : 0
  const breakEvenStarts = netPerStart > 0 ? fixed / netPerStart : null

  return {
    leads, contacted, qualified, bookings, attended, starts,
    agencyFees, totalMarketingCost,
    adCostPerStart: div(i.adBudget, starts),
    totalCostPerStart: div(totalMarketingCost, starts),
    contractedRevenue,
    collectedRevenue: contractedRevenue * i.collectionRate,
    treatmentContribution,
    contributionAfterMarketing: treatmentContribution - totalMarketingCost,
    breakEvenCostPerStart: contributionPerStart,
    breakEvenStarts,
    breakEvenLeadToStart: breakEvenStarts !== null && leads > 0 ? breakEvenStarts / leads : null,
  }
}

/** Conservative and optimistic cases move every rate, and the cost per enquiry the other way, by one step. */
export function scenario(base: EconomicsInputs, kind: 'conservative' | 'expected' | 'optimistic', step = 0.2): EconomicsInputs {
  if (kind === 'expected') return base
  const f = kind === 'conservative' ? 1 - step : 1 + step
  return {
    ...base,
    costPerLead: base.costPerLead / f,
    contactRate: clampRate(base.contactRate * f),
    qualificationRate: clampRate(base.qualificationRate * f),
    bookingRate: clampRate(base.bookingRate * f),
    attendanceRate: clampRate(base.attendanceRate * f),
    acceptanceRate: clampRate(base.acceptanceRate * f),
  }
}

/** How many concepts to run at once for a budget, from the agency's own table. A planning heuristic, not a Meta requirement. */
export function conceptsForBudget(monthly: number, table: { monthly: number; min: number; max: number }[]): { min: number; max: number } | null {
  const rows = [...table].sort((a, b) => a.monthly - b.monthly)
  if (!rows.length || !(monthly > 0)) return null
  let pick = rows[0]
  for (const row of rows) if (monthly >= row.monthly) pick = row
  return { min: pick.min, max: pick.max }
}
