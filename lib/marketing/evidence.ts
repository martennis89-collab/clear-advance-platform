import { div, type Delivery, type Outcomes } from './metrics'
import type { EvidenceStatus } from './types'

/**
 * How much an experiment's figures can be trusted, and what they suggest.
 *
 * This is decision SUPPORT. It proposes an evidence status with its reasons
 * and a confidence; a person records the evaluation. It never declares a
 * winner from a handful of leads, and for an observational test it says in
 * plain words that Meta chose who saw what, so a difference between two ads
 * is not a measured effect.
 *
 * Every threshold comes from Settings. None is a universal rule: there is no
 * "kill after 48 hours" and no "scale by 20%" in here, on purpose.
 */

export interface VariantFigures {
  label: string
  isControl: boolean
  delivery: Delivery
  outcomes: Outcomes | null
  days: number
}

export interface EvidenceInput {
  design: 'observational' | 'controlled'
  variants: VariantFigures[]
  /** Things that changed during the test, as the team recorded them. */
  confounders: string
  /** Days since the test's last day; late outcomes arrive for weeks. */
  daysSinceEnd: number
  thresholds: Record<string, number>
}

export interface EvidenceAssessment {
  suggested: Exclude<EvidenceStatus, 'untested' | 'needs_retesting'>
  confidence: 'low' | 'medium' | 'high'
  reasons: string[]
  limitations: string[]
  /** Present only for a controlled test with enough data on both sides. */
  comparison: { metric: string; a: number; b: number; z: number; p: number; note: string } | null
}

/** Two-sided p-value for a difference between two proportions. Normal approximation; refused for small counts. */
export function twoProportionTest(x1: number, n1: number, x2: number, n2: number): { z: number; p: number } | null {
  if (n1 < 30 || n2 < 30 || x1 + x2 < 10 || n1 - x1 + (n2 - x2) < 10) return null
  const p1 = x1 / n1
  const p2 = x2 / n2
  const pooled = (x1 + x2) / (n1 + n2)
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2))
  if (se === 0) return null
  const z = (p1 - p2) / se
  return { z, p: 2 * (1 - normalCdf(Math.abs(z))) }
}

function normalCdf(x: number): number {
  // Abramowitz and Stegun 26.2.17; accurate to about 1e-7, ample for a p-value shown to two places.
  const t = 1 / (1 + 0.2316419 * x)
  const d = 0.3989422804014327 * Math.exp((-x * x) / 2)
  const tail = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  return 1 - tail
}

export function assessEvidence(input: EvidenceInput): EvidenceAssessment {
  const t = input.thresholds
  const reasons: string[] = []
  const limitations: string[] = []
  const all = input.variants
  const impressions = all.reduce((n, v) => n + v.delivery.impressions, 0)
  const spend = all.reduce((n, v) => n + v.delivery.spend, 0)
  const leads = all.reduce((n, v) => n + (v.outcomes?.leads ?? 0), 0)
  const qualified = all.reduce((n, v) => n + (v.outcomes?.qualified ?? 0), 0)
  const attended = all.reduce((n, v) => n + (v.outcomes?.attended ?? 0), 0)
  const won = all.reduce((n, v) => n + (v.outcomes?.won ?? 0), 0)

  if (input.design === 'observational') {
    limitations.push('Observational: Meta decided which ad each person saw, so a difference between ads is not a measured effect of the creative.')
  }
  if (input.confounders.trim()) limitations.push(`Recorded changes during the test: ${input.confounders.trim()}`)
  if (input.daysSinceEnd < 30) limitations.push('Ended less than 30 days ago: bookings, attendance and treatment decisions for these enquiries are still arriving.')
  if (all.some((v) => v.outcomes === null)) limitations.push('CRM outcomes are missing for at least one variant (no linked ad identifier), so only delivery figures were used for it.')

  // Delivery comes first: an ad nobody saw has not failed, it has not been tested.
  if (impressions < (t.min_impressions_for_delivery ?? 1000) || spend < (t.min_spend_for_judgement ?? 30)) {
    reasons.push(`Only ${Math.round(impressions)} impressions and ${spend.toFixed(2)} spent. Investigate delivery before judging the creative.`)
    return { suggested: 'insufficient_data', confidence: 'low', reasons, limitations, comparison: null }
  }
  if (leads < (t.min_leads_for_promising ?? 8)) {
    const expensive = spend >= (t.min_spend_for_judgement ?? 30) * 5
    reasons.push(`${leads} enquiries from ${spend.toFixed(2)} spent.`)
    if (expensive && leads === 0) {
      reasons.push('Meaningful spend with no enquiries at all.')
      return { suggested: 'unsuccessful', confidence: 'low', reasons, limitations, comparison: null }
    }
    reasons.push('Too few enquiries to say anything about quality.')
    return { suggested: 'insufficient_data', confidence: 'low', reasons, limitations, comparison: null }
  }

  const qualRate = div(qualified, leads) ?? 0
  reasons.push(`${leads} enquiries, ${qualified} qualified (${Math.round(qualRate * 100)}%), ${attended} attended, ${won} accepted treatment.`)

  let comparison: EvidenceAssessment['comparison'] = null
  if (input.design === 'controlled' && all.length === 2 && all.every((v) => v.outcomes)) {
    const [a, b] = all
    const test = twoProportionTest(a.outcomes!.qualified, a.outcomes!.leads, b.outcomes!.qualified, b.outcomes!.leads)
    if (test) {
      comparison = {
        metric: 'qualification rate', a: a.outcomes!.qualified / a.outcomes!.leads, b: b.outcomes!.qualified / b.outcomes!.leads, z: test.z, p: test.p,
        note: test.p < 0.05 ? 'The difference is unlikely to be chance alone (p < 0.05). One test, one clinic.' : 'The difference is within what chance alone produces at this sample size.',
      }
    } else {
      limitations.push('Too few enquiries per variant for a significance test; no p-value is given rather than a misleading one.')
    }
  }

  if (qualRate < (t.low_qualification_rate ?? 0.3) && leads >= (t.min_leads_for_quality ?? 10)) {
    reasons.push('Enquiries are arriving but few qualify: the message or offer is attracting the wrong people, or the qualification step needs work.')
    return { suggested: 'unsuccessful', confidence: input.design === 'controlled' ? 'medium' : 'low', reasons, limitations, comparison }
  }
  if (attended >= (t.min_attended_for_validated ?? 5) && won >= 1 && input.daysSinceEnd >= 30) {
    reasons.push('Enough attended consultations, at least one accepted treatment, and the outcomes have had time to arrive.')
    return { suggested: 'validated', confidence: input.design === 'controlled' && comparison && comparison.p < 0.05 ? 'high' : 'medium', reasons, limitations, comparison }
  }
  if (qualified >= 3) {
    reasons.push('Qualified enquiries at a reasonable rate; attended consultations and treatment decisions are not yet enough to call it validated.')
    return { suggested: 'promising', confidence: 'low', reasons, limitations, comparison }
  }
  reasons.push('Nothing in the figures points clearly either way.')
  return { suggested: 'inconclusive', confidence: 'low', reasons, limitations, comparison }
}

export interface Recommendation {
  title: string
  reasoning: string
  evidence: string
  confidence: 'low' | 'medium' | 'high'
  impact: 'low' | 'medium' | 'high'
  action: string
  risk: string
}

/**
 * What to look at next, given one ad's or one campaign's funnel. A
 * recommendation is a suggestion with its evidence; it is not an action and
 * nothing acts on it without a person.
 */
export function recommend(d: Delivery, o: Outcomes | null, t: Record<string, number>): Recommendation[] {
  const out: Recommendation[] = []
  const figures = `${Math.round(d.impressions)} impressions, ${d.spend.toFixed(2)} spent${o ? `, ${o.leads} enquiries, ${o.qualified} qualified, ${o.booked} booked, ${o.attended} attended, ${o.won} accepted` : ''}`

  if (d.impressions < (t.min_impressions_for_delivery ?? 1000)) {
    out.push({
      title: 'Investigate delivery before judging', evidence: figures, confidence: 'high', impact: 'medium',
      reasoning: 'It has not been shown to enough people to say anything about it.',
      action: 'Check review status, budget share within the ad set and whether another ad is taking the delivery.',
      risk: 'Declaring a creative a failure that was never really shown.',
    })
    return out
  }
  if (!o) return out
  const enough = o.leads >= (t.min_leads_for_quality ?? 10)
  const rate = (a: number, b: number) => div(a, b) ?? 0

  if (enough && rate(o.qualified, o.leads) < (t.low_qualification_rate ?? 0.3)) {
    out.push({
      title: 'Cheap enquiries, poor quality', evidence: figures, confidence: 'medium', impact: 'high',
      reasoning: 'Enquiries arrive but few qualify, so cost per enquiry is flattering the result.',
      action: 'Review the message, the offer and the qualification questions. Compare against cost per qualified enquiry, not cost per enquiry.',
      risk: 'Optimising toward more of the same low-quality enquiries.',
    })
  } else if (enough && rate(o.booked, o.leads) < (t.low_booking_rate ?? 0.3)) {
    out.push({
      title: 'Good enquiries, few bookings', evidence: figures, confidence: 'medium', impact: 'high',
      reasoning: 'Quality is acceptable but enquiries are not becoming consultations. That is usually follow-up, not creative.',
      action: 'Check time to first contact, number of contact attempts and who is responsible for calling.',
      risk: 'Replacing creatives that are working while the real loss is after the enquiry.',
    })
  } else if (o.booked >= 5 && rate(o.attended, o.booked) < (t.low_attendance_rate ?? 0.6)) {
    out.push({
      title: 'Bookings are not being attended', evidence: figures, confidence: 'medium', impact: 'medium',
      reasoning: 'Consultations are booked and then missed.',
      action: 'Review reminders and whether the ad and landing page set accurate expectations of the visit.',
      risk: 'Clinic time lost to no-shows; the clinic loses confidence in the campaign.',
    })
  } else if (o.attended >= 5 && rate(o.won, o.attended) < (t.low_acceptance_rate ?? 0.25)) {
    out.push({
      title: 'Consultations are not becoming treatments', evidence: figures, confidence: 'low', impact: 'high',
      reasoning: 'Patients attend and do not proceed. This is beyond what an ad controls.',
      action: 'With the clinic, look at offer alignment, clinical suitability of who is being attracted, and the consultation experience.',
      risk: 'Treatment decisions take weeks; a recent period under-counts them.',
    })
  } else if (enough && o.qualified >= 5) {
    out.push({
      title: 'Performing: test another execution of this concept', evidence: figures, confidence: 'low', impact: 'medium',
      reasoning: 'The concept is producing qualified enquiries.',
      action: 'Keep the current creative running and add a genuinely different execution of the same concept, or a new concept alongside it.',
      risk: 'Switching off a working creative to make room for an untested one.',
    })
  }
  if (d.spend >= (t.min_spend_for_judgement ?? 30) * 5 && o.leads === 0) {
    out.push({
      title: 'Meaningful spend, no enquiries', evidence: figures, confidence: 'medium', impact: 'medium',
      reasoning: 'It has been shown and paid for and has produced nothing.',
      action: 'Consider pausing or replacing this execution. Check the landing page and tracking first.',
      risk: 'A broken form or missing tracking looks exactly like a creative that does not work.',
    })
  }
  return out
}
