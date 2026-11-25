import { assessEvidence, type EvidenceAssessment, type VariantFigures } from '@/lib/marketing/evidence'
import { daysBetween, lineMetrics, loadAdRows, loadFunnel } from '@/lib/marketing/funnel'
import { sumDelivery, sumOutcomes } from '@/lib/marketing/metrics'
import { list, type Db } from '@/lib/marketing/service'
import type { Ad, Client, DataSource, Experiment, ExperimentVariant, Settings } from '@/lib/marketing/types'

/**
 * An experiment's figures for its window, per variant.
 *
 * Delivery is read from the variant's ad. Outcomes are the CRM's counts for
 * enquiries that carry that ad's Meta id, exactly. A variant whose ad has no
 * id, or whose client has no CRM, has NO outcomes (null) and says why; it is
 * never given a share of the client's enquiries.
 */

export interface VariantView {
  variant: ExperimentVariant
  ad: Pick<Ad, 'id' | 'name' | 'external_id' | 'campaign_id' | 'publication_status' | 'delivery_status'> | null
  figures: VariantFigures
  metrics: Record<string, number | null>
  sources: DataSource[]
  /** Why there are no CRM outcomes for this variant, when there are none. */
  noOutcomes: string | null
}

export interface ExperimentFigures {
  from: string | null
  to: string | null
  days: number
  daysSinceEnd: number
  hasCrm: boolean
  variants: VariantView[]
  assessment: EvidenceAssessment | null
}

export async function loadExperimentFigures(db: Db, experiment: Experiment, client: Client, variants: ExperimentVariant[], settings: Settings, today: string): Promise<ExperimentFigures> {
  const from = experiment.start_date && experiment.start_date <= today ? experiment.start_date : null
  // The window closes on the review date once it has passed: figures after it were not part of what was planned.
  const to = from ? (experiment.review_date && experiment.review_date < today && experiment.review_date >= from ? experiment.review_date : today) : null
  const adIds = [...new Set(variants.map((v) => v.ad_id).filter((x): x is string => Boolean(x)))]
  const ads = adIds.length
    ? await list<NonNullable<VariantView['ad']>>(db.from('mkt_ads').select('id, name, external_id, campaign_id, publication_status, delivery_status').in('id', adIds), 'ads')
    : []
  const [rows, funnel] = from && to
    ? await Promise.all([loadAdRows(db, adIds, from, to), client.organization_id ? loadFunnel(db, client.organization_id, from, to) : Promise.resolve(null)])
    : [[], null]
  const hasCrm = funnel !== null
  const days = from && to ? daysBetween(from, to) + 1 : 0

  const views: VariantView[] = variants.map((variant) => {
    const ad = ads.find((a) => a.id === variant.ad_id) ?? null
    const own = ad ? rows.filter((r) => r.ad_id === ad.id) : []
    const delivery = sumDelivery(own)
    const outcomes = hasCrm && ad?.external_id ? sumOutcomes(funnel!.filter((f) => f.ad_ref === ad.external_id)) : null
    const noOutcomes = outcomes
      ? null
      : !ad ? 'no ad is linked to this variant'
        : !client.organization_id ? 'the client has no linked CRM'
          : !hasCrm ? 'the CRM counts could not be read'
            : 'the ad has no Meta id, so enquiries cannot be matched to it'
    return {
      variant, ad, figures: { label: variant.label, isControl: variant.is_control, delivery, outcomes, days },
      metrics: lineMetrics(delivery, outcomes), sources: [...new Set(own.map((r) => r.source))].sort(), noOutcomes,
    }
  })

  const assessment = from && to && views.length
    ? assessEvidence({ design: experiment.design, variants: views.map((v) => v.figures), confounders: experiment.confounders ?? '', daysSinceEnd: daysBetween(to, today), thresholds: settings.thresholds ?? {} })
    : null
  return { from, to, days, daysSinceEnd: to ? daysBetween(to, today) : 0, hasCrm, variants: views, assessment }
}

/** What is kept with an evaluation: the figures as they were when the person decided. Counts only. */
export function snapshotOf(f: ExperimentFigures, design: Experiment['design'], now: string): Record<string, unknown> {
  return {
    generated_at: now,
    design,
    window: { from: f.from, to: f.to, days: f.days, days_since_end: f.daysSinceEnd },
    crm_linked: f.hasCrm,
    variants: f.variants.map((v) => ({
      label: v.variant.label, is_control: v.variant.is_control, ad: v.ad?.name ?? null, sources: v.sources,
      delivery: v.figures.delivery, outcomes: v.figures.outcomes, no_outcomes_reason: v.noOutcomes,
    })),
    assessment: f.assessment,
  }
}

export interface FrozenEvaluation {
  generated_at?: string
  design?: string
  window?: { from: string | null; to: string | null; days: number; days_since_end: number }
  crm_linked?: boolean
  variants?: { label: string; is_control: boolean; ad: string | null; sources: DataSource[]; delivery: VariantFigures['delivery']; outcomes: VariantFigures['outcomes']; no_outcomes_reason: string | null }[]
  assessment?: EvidenceAssessment | null
}
