import type { EXPERIMENT_CATEGORIES } from '@/lib/marketing/types'

/**
 * Starting points for an experiment. A template fills in the shape of a good
 * question; the person still writes the question. Kept out of actions.ts
 * because the pages read these too.
 */

type Category = (typeof EXPERIMENT_CATEGORIES)[number]

export const PRIMARY_METRICS: [string, string, string][] = [
  ['cost_per_qualified_lead', 'Cost per qualified enquiry', 'ad spend per qualified enquiry'],
  ['cost_per_booked', 'Cost per booked consultation', 'ad spend per booked consultation'],
  ['cost_per_attended', 'Cost per attended consultation', 'ad spend per attended consultation'],
  ['qualification_rate', 'Qualification rate', 'qualified as a share of enquiries'],
  ['booking_rate', 'Enquiry-to-booking rate', 'booked consultations as a share of enquiries'],
  ['cpl', 'Cost per enquiry', 'ad spend per enquiry in the CRM'],
  ['ctr', 'CTR', 'clicks as a share of impressions'],
]
export const metricLabel = (key: string): string => PRIMARY_METRICS.find(([k]) => k === key)?.[1] ?? key.replaceAll('_', ' ')

/** The key of `funnelMetrics` that carries each primary metric. */
export const METRIC_KEY: Record<string, string> = {
  cost_per_qualified_lead: 'cpql', cost_per_booked: 'cpb', cost_per_attended: 'cpa', qualification_rate: 'qualification_rate', booking_rate: 'booking_rate', cpl: 'cpl', ctr: 'ctr',
}
export const metricIsMoney = (key: string): boolean => key.startsWith('cost_') || key === 'cpl'

export const CATEGORY_LABELS: Record<Category, string> = {
  concept: 'Concept', execution: 'Execution', offer: 'Offer', hook: 'Hook', format: 'Format', landing_page: 'Landing page', audience: 'Audience',
  cta: 'CTA', follow_up: 'Follow-up', booking: 'Booking process', qualification: 'Qualification flow',
}

export interface Template { key: string; label: string; category: Category; hypothesis: string; metric: string; rule: string; design: 'observational' | 'controlled' }

const RULE_QUALITY = 'Judge on cost per qualified enquiry, not cost per enquiry. Do not decide before each variant has had real delivery and the review date has passed. If the figures are thin, record "insufficient data" and extend or retest rather than pick a winner.'

export const TEMPLATES: Template[] = [
  { key: 'concept', label: 'Concept test', category: 'concept', design: 'observational', metric: 'cost_per_qualified_lead',
    hypothesis: 'If we run concept … alongside the current concepts, then cost per qualified enquiry will be lower, because …', rule: RULE_QUALITY },
  { key: 'execution', label: 'Execution test', category: 'execution', design: 'observational', metric: 'cost_per_qualified_lead',
    hypothesis: 'If we produce concept … as … instead of …, then more of the people it reaches will enquire and qualify, because …', rule: RULE_QUALITY },
  { key: 'offer', label: 'Offer test', category: 'offer', design: 'controlled', metric: 'cost_per_booked',
    hypothesis: 'If we offer … instead of …, then more enquiries will book a consultation, because …',
    rule: 'Judge on cost per booked consultation and on attendance. An offer that books more and attends less has not won. Both offers must be approved by the clinic before the test starts.' },
  { key: 'hook', label: 'Hook test', category: 'hook', design: 'observational', metric: 'cost_per_qualified_lead',
    hypothesis: 'If we open concept … with the hook “…” instead of “…”, then more of the right people will stop and enquire, because …',
    rule: 'CTR shows whether the hook stops people; cost per qualified enquiry shows whether it stops the right ones. A higher CTR with a lower qualification rate is not a win.' },
  { key: 'format', label: 'Format test', category: 'format', design: 'observational', metric: 'cost_per_qualified_lead',
    hypothesis: 'If we show concept … as a … instead of a …, then cost per qualified enquiry will be lower, because …', rule: RULE_QUALITY },
  { key: 'landing_page', label: 'Landing page test', category: 'landing_page', design: 'controlled', metric: 'qualification_rate',
    hypothesis: 'If the landing page … instead of …, then a larger share of visitors will enquire and qualify, because …',
    rule: 'Split traffic evenly between the two pages for the whole test and change nothing else. Judge on qualification rate and landing page conversion together.' },
  { key: 'audience', label: 'Audience test', category: 'audience', design: 'controlled', metric: 'cost_per_qualified_lead',
    hypothesis: 'If we target … instead of the broad local audience, then cost per qualified enquiry will be lower, because …',
    rule: 'Separate ad sets with the same creatives and comparable budgets, or a platform split test. A narrower audience usually costs more per impression; judge on qualified enquiries.' },
  { key: 'cta', label: 'CTA test', category: 'cta', design: 'observational', metric: 'cost_per_qualified_lead',
    hypothesis: 'If the call to action is “…” instead of “…”, then more enquiries will qualify, because …', rule: RULE_QUALITY },
  { key: 'follow_up', label: 'Follow-up test', category: 'follow_up', design: 'controlled', metric: 'booking_rate',
    hypothesis: 'If enquiries are first contacted within … instead of …, then more of them will book, because …',
    rule: 'This changes what happens after the enquiry, so keep the ads unchanged. Judge on enquiry-to-booking rate for enquiries created in the test window, and wait for late bookings before deciding.' },
  { key: 'booking', label: 'Booking process test', category: 'booking', design: 'controlled', metric: 'cost_per_attended',
    hypothesis: 'If booking a consultation works by … instead of …, then more booked consultations will be attended, because …',
    rule: 'Judge on attendance, not on bookings. Attendance is recorded days or weeks later; do not evaluate until it has had time to arrive.' },
  { key: 'qualification', label: 'Qualification flow test', category: 'qualification', design: 'controlled', metric: 'qualification_rate',
    hypothesis: 'If the questionnaire asks … instead of …, then a larger share of enquiries will be qualified without losing bookings, because …',
    rule: 'Judge on qualification rate and on bookings together: a stricter flow that qualifies more and books fewer has only moved the loss.' },
]

export const DESIGNS: [string, string][] = [['observational', 'Observational'], ['controlled', 'Controlled']]

export const EXPERIMENT_STATUSES = ['draft', 'planned', 'running', 'in_review', 'completed', 'cancelled'] as const
export const STATUS_LABELS: Record<(typeof EXPERIMENT_STATUSES)[number], string> = {
  draft: 'Draft', planned: 'Planned', running: 'Running', in_review: 'In review', completed: 'Completed', cancelled: 'Cancelled',
}

export const EVALUATION_STATUSES = ['insufficient_data', 'inconclusive', 'promising', 'validated', 'unsuccessful', 'needs_retesting'] as const
