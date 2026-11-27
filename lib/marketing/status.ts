import type { Ad, Applicability, Asset, Brief, Client, Concept, EvidenceStatus, Experiment, OperationalStatus, Override } from './types'

/**
 * The three statuses of a concept for one client, derived from the records
 * that hang off it. Nobody types these in; they follow from what exists.
 *
 * They are three answers to three questions and are never merged:
 *
 *   operational    what is being done with it       (briefs, assets, ads)
 *   evidence       what testing has shown           (evaluated experiments)
 *   applicability  whether it suits this client     (verified facts, a person)
 *
 * A concept can be in active delivery AND already promising. It can have one
 * paused ad and one delivering ad. Both are ordinary, which is why one word
 * could never describe it.
 *
 * Pure functions: no database, no clock except the one passed in.
 */

export interface ConceptRecords {
  briefs: Pick<Brief, 'status'>[]
  /** `id` and `asset_id` let a creative that already ran in an ad be told apart from one still waiting to be used. */
  assets: (Pick<Asset, 'status'> & { id?: string })[]
  ads: (Pick<Ad, 'publication_status' | 'delivery_status' | 'last_delivery_on'> & { asset_id?: string | null })[]
  experiments: Pick<Experiment, 'status' | 'evidence_status' | 'evaluated_at' | 'review_date'>[]
  /** True when the client's plan includes it although nothing has been made yet. */
  planned?: boolean
}

/**
 * What is being done, taking the furthest-along live thing as the answer.
 *
 * Order of precedence, highest first. "Published" is not "active delivery":
 * an ad counts as delivering only when delivery was actually observed.
 */
export function operationalStatus(r: ConceptRecords): OperationalStatus {
  const live = r.ads.filter((a) => a.publication_status !== 'archived')
  if (live.some((a) => a.publication_status === 'published' && a.delivery_status === 'delivering')) return 'active_delivery'
  if (live.some((a) => a.publication_status === 'published')) return 'published'

  // A creative that is in a paused or stopped ad has been used: it is not waiting to be published.
  // Without this a paused concept read as "ready to publish" for as long as its creative stayed approved.
  const ran = new Set(live.filter((a) => a.asset_id && (a.publication_status === 'paused' || a.delivery_status === 'stopped')).map((a) => a.asset_id))
  const assets = r.assets.filter((a) => a.status !== 'archived' && !(a.id && ran.has(a.id)))
  const briefs = r.briefs.filter((b) => b.status !== 'archived')
  if (assets.some((a) => a.status === 'ready')) return 'ready_to_publish'
  if (assets.some((a) => a.status === 'approved')) return 'approved'
  if (assets.some((a) => a.status === 'in_review')) return 'awaiting_review'
  if (assets.some((a) => a.status === 'draft' || a.status === 'revision_requested')) return 'in_production'
  // Everything that ran has been paused or has stopped delivering, and nothing newer is being made.
  if (live.some((a) => a.publication_status === 'paused' || a.delivery_status === 'stopped')) return 'paused'
  if (briefs.some((b) => b.status === 'approved')) return 'in_production'
  if (briefs.length > 0) return 'brief_created'
  // An ad that exists and was never seen published or delivering (set up by hand, or imported with its state unknown) is a plan. It is not an archive: nothing was archived.
  if (live.length > 0) return 'planned'

  if (r.ads.length + r.assets.length + r.briefs.length > 0) return 'archived'
  return r.planned ? 'planned' : 'not_planned'
}

/**
 * What the evidence says: the most recent evaluated experiment decides, unless
 * that evaluation is older than `staleDays`, in which case it needs retesting.
 * A running experiment with no evaluation yet is "insufficient data" - it is
 * being tested, it has shown nothing.
 */
export function evidenceStatus(r: ConceptRecords, today: string, staleDays: number): EvidenceStatus {
  const evaluated = r.experiments
    .filter((e) => e.status === 'completed' && e.evidence_status && e.evaluated_at)
    .sort((a, b) => (a.evaluated_at! < b.evaluated_at! ? 1 : -1))
  const latest = evaluated[0]
  if (!latest) {
    return r.experiments.some((e) => e.status === 'running' || e.status === 'in_review') ? 'insufficient_data' : 'untested'
  }
  const age = (Date.parse(today) - Date.parse(latest.evaluated_at!)) / 86_400_000
  const stillRunning = r.experiments.some((e) => e.status === 'running')
  if (age > staleDays && !stillRunning && (latest.evidence_status === 'promising' || latest.evidence_status === 'validated')) {
    return 'needs_retesting'
  }
  return latest.evidence_status!
}

/**
 * Whether a concept suits a client. A person's decision wins. Otherwise a
 * concept that needs a fact the clinic has not verified (financing, pricing,
 * a clinician's qualification) is held for review with the reason said.
 */
export function applicability(
  subject: { requires: string[] },
  client: Pick<Client, 'verified_facts'>,
  override?: Pick<Override, 'applicability' | 'applicability_reason'> | null,
): { status: Applicability; reason: string | null; decidedBy: 'person' | 'rule' } {
  if (override?.applicability) {
    return { status: override.applicability, reason: override.applicability_reason ?? null, decidedBy: 'person' }
  }
  const missing = subject.requires.filter((fact) => !client.verified_facts.includes(fact))
  if (missing.length) {
    return { status: 'requires_review', reason: `Needs verified: ${missing.map((m) => REQUIRE_LABELS[m] ?? m).join(', ')}`, decidedBy: 'rule' }
  }
  return { status: 'applicable', reason: null, decidedBy: 'rule' }
}

export const REQUIRE_LABELS: Record<string, string> = {
  financing: 'financing terms',
  pricing: 'published pricing',
  children: 'treats children',
  teens: 'treats teenagers',
  scanner: 'intraoral scanner',
  clinician_credentials: 'clinician qualifications',
  orthodontist: 'the treating clinician holds the orthodontist specialty (the title „ортодонт“ may be used)',
  invisalign_provider: 'Invisalign provider status (the brand name may be used)',
  clinic_media: 'real clinic photos or video',
  patient_consent: 'patient consent for imagery',
  case_studies: 'verified case studies',
  ai_assistant_live: 'AI patient assistant is live and may be advertised',
  ai_operations_live: 'AI operations service is available to sell',
}

export interface CellSummary {
  operational: OperationalStatus
  evidence: EvidenceStatus
  applicability: Applicability
  applicabilityReason: string | null
  /** Set when a person overruled a derived status; the screens show the reason. */
  manual: { operational: boolean; evidence: boolean; reason: string | null }
  creatives: number
  activeAds: number
  completedExperiments: number
  runningExperiments: number
  lastTested: string | null
}

/** One matrix cell: a concept for a client, with any manual override applied on top. */
export function summariseConcept(
  concept: Pick<Concept, 'requires'>,
  client: Pick<Client, 'verified_facts'>,
  records: ConceptRecords,
  override: Override | null | undefined,
  today: string,
  staleDays: number,
): CellSummary {
  const a = applicability(concept, client, override)
  const lastTested = records.experiments
    .map((e) => e.evaluated_at)
    .filter((d): d is string => Boolean(d))
    .sort()
    .at(-1) ?? null
  return {
    operational: override?.manual_operational ?? operationalStatus(records),
    evidence: override?.manual_evidence ?? evidenceStatus(records, today, staleDays),
    applicability: a.status,
    applicabilityReason: a.reason,
    manual: { operational: Boolean(override?.manual_operational), evidence: Boolean(override?.manual_evidence), reason: override?.manual_reason ?? null },
    creatives: records.assets.filter((x) => x.status !== 'archived').length,
    activeAds: records.ads.filter((x) => x.publication_status === 'published' && x.delivery_status === 'delivering').length,
    completedExperiments: records.experiments.filter((e) => e.status === 'completed').length,
    runningExperiments: records.experiments.filter((e) => e.status === 'running').length,
    lastTested,
  }
}

const OPERATIONAL_RANK: OperationalStatus[] = [
  'active_delivery', 'published', 'ready_to_publish', 'approved', 'awaiting_review', 'in_production', 'brief_created', 'planned', 'paused', 'archived', 'not_planned',
]
const EVIDENCE_RANK: EvidenceStatus[] = [
  'validated', 'promising', 'needs_retesting', 'inconclusive', 'insufficient_data', 'untested', 'unsuccessful',
]

/**
 * An angle is summarised from its concepts: the furthest-along operational
 * status, and the strongest evidence any of its concepts has. "Unsuccessful"
 * ranks last on purpose: one failed concept does not make an angle a failure
 * while another of its concepts is still open (untested, or being tested). An
 * angle is unsuccessful only when every concept of it that was judged failed.
 */
export function summariseAngle(cells: CellSummary[]): CellSummary {
  const relevant = cells.filter((c) => c.applicability !== 'not_applicable')
  const pool = relevant.length ? relevant : cells
  const pick = <T,>(rank: T[], values: T[], fallback: T): T => rank.find((r) => values.includes(r)) ?? fallback
  return {
    operational: pick(OPERATIONAL_RANK, pool.map((c) => c.operational), 'not_planned'),
    evidence: pick(EVIDENCE_RANK, pool.map((c) => c.evidence), 'untested'),
    applicability: cells.length === 0 ? 'requires_review' : relevant.some((c) => c.applicability === 'applicable') ? 'applicable' : relevant.length ? 'requires_review' : 'not_applicable',
    applicabilityReason: null,
    manual: { operational: pool.some((c) => c.manual.operational), evidence: pool.some((c) => c.manual.evidence), reason: null },
    creatives: pool.reduce((n, c) => n + c.creatives, 0),
    activeAds: pool.reduce((n, c) => n + c.activeAds, 0),
    completedExperiments: pool.reduce((n, c) => n + c.completedExperiments, 0),
    runningExperiments: pool.reduce((n, c) => n + c.runningExperiments, 0),
    lastTested: pool.map((c) => c.lastTested).filter((d): d is string => Boolean(d)).sort().at(-1) ?? null,
  }
}

/** Where a client's concepts sit across awareness levels; used to show concentration. */
export function awarenessCoverage(concepts: { awareness: number[]; active: boolean }[]): { level: number; total: number; active: number }[] {
  return [1, 2, 3, 4, 5].map((level) => ({
    level,
    total: concepts.filter((c) => c.awareness.includes(level)).length,
    active: concepts.filter((c) => c.active && c.awareness.includes(level)).length,
  }))
}

/**
 * Whether a campaign is delivering, read from its ads. Not a stored status:
 * a campaign is "active" only while at least one of its ads was observed
 * delivering, which a person recording "published" does not make true.
 */
export type CampaignDelivery = 'delivering' | 'not_delivering' | 'unknown'

export const CAMPAIGN_DELIVERY_LABELS: Record<CampaignDelivery, string> = {
  delivering: 'Active delivery',
  not_delivering: 'Not delivering',
  unknown: 'Delivery not known',
}

export function campaignDelivery(ads: Pick<Ad, 'publication_status' | 'delivery_status'>[]): CampaignDelivery {
  const live = ads.filter((a) => a.publication_status !== 'archived')
  if (live.some((a) => a.delivery_status === 'delivering')) return 'delivering'
  if (live.some((a) => a.delivery_status === 'no_delivery' || a.delivery_status === 'stopped')) return 'not_delivering'
  return 'unknown'
}
