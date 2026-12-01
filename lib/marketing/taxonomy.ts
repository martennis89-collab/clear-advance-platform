/**
 * The creative-diversity taxonomy: how any concept is classified, and what
 * makes two creatives two concepts rather than one concept twice.
 *
 * It is a ClearAdvance operating framework. It is not something Meta
 * publishes, and it sets no number of creatives. It exists so that "diverse"
 * is something a person can check: two creatives are different concepts when
 * they differ in a dimension a viewer would experience as a different idea
 * (who it speaks to, which doubt it answers, what it says, what it offers, how
 * it proves it, how it tells it). A changed colour, crop, aspect ratio, text
 * position or a reworded line is the same concept.
 *
 * Nothing here ranks, selects or recommends. It classifies what exists.
 */
import type { Angle, Concept } from './types.ts'

export const PROVENANCE = {
  official_brand: 'Official Invisalign consumer messaging',
  official_corporate: 'Official Align Technology announcement or provider guidance',
  published_case_study: 'Published brand campaign case study',
  third_party_archive: 'Third-party creative archive',
  observed_advertising: 'Observed competitor advertising',
  platform_official: 'Official platform source (Meta)',
  external_practitioner: 'External practitioner guidance',
  clearadvance_interpretation: 'ClearAdvance strategic interpretation',
  hypothesis: 'Hypothesis requiring testing',
} as const
export type Provenance = keyof typeof PROVENANCE

export const OFFER_TYPES = {
  consultation: 'Consultation',
  consultation_with_scan: 'Consultation with digital scan',
  educational_content: 'Educational content (no booking asked)',
  self_assessment: 'Questionnaire or self-assessment',
  second_opinion: 'Second opinion',
  financing_explained: 'Cost and payment options explained',
  discovery_visit: 'No-obligation discovery visit',
  none: 'No offer (awareness only)',
} as const

export const PROOF_TYPES = {
  clinician_credentials: 'Verified clinician credentials',
  clinician_explanation: 'The clinician explaining in person',
  process_transparency: 'The process shown step by step',
  technology_demonstration: 'Technology shown in use',
  patient_story: 'A real patient\'s story (documented consent)',
  clinic_authenticity: 'The real clinic and team',
  balanced_comparison: 'A balanced comparison of options',
  written_terms: 'The clinic\'s written terms (price, payment)',
  none: 'No proof element (emotional or awareness message)',
} as const

export const STORY_TYPES = {
  everyday_moment: 'Everyday moment',
  day_in_the_life: 'Day in the life',
  question_and_answer: 'Question and answer',
  myth_versus_fact: 'Myth versus fact',
  step_by_step: 'Step-by-step explanation',
  doctor_to_camera: 'Doctor to camera',
  patient_journey: 'Patient journey',
  checklist: 'Checklist or question list',
  comparison: 'Side-by-side comparison',
  statement: 'A single statement',
  documentary: 'Documentary observation',
} as const

export const VISUAL_TREATMENTS = {
  lifestyle_portrait: 'Lifestyle portrait',
  clinic_authentic: 'Authentic clinic footage or photography',
  clinician_led: 'Clinician on camera',
  digital_screen: 'Scan or planning screen',
  typographic: 'Typographic',
  product_closeup: 'Product close-up',
  parent_and_child: 'Parent and child, parent addressed',
} as const

/** The patient journey as the library names it. A stage describes a message, never a person who sees it. */
export const FUNNEL_STAGES = {
  awareness: 'Awareness',
  information: 'Information seeking',
  assessment: 'Educational assessment',
  enquiry: 'Enquiry',
  booking: 'Consultation booking',
  attendance: 'Consultation attendance',
  consideration: 'Treatment consideration',
  start: 'Treatment start',
} as const

export const CTA_TYPES = {
  book_consultation: 'Book a consultation',
  learn_more: 'Learn more',
  take_assessment: 'Answer a short questionnaire',
  ask_question: 'Ask a question',
  see_process: 'See how it works',
} as const

export type ConceptTaxonomy = {
  offer?: keyof typeof OFFER_TYPES
  proof?: keyof typeof PROOF_TYPES
  story?: keyof typeof STORY_TYPES
  visual?: keyof typeof VISUAL_TREATMENTS
  funnel?: (keyof typeof FUNNEL_STAGES)[]
  cta?: keyof typeof CTA_TYPES
  /** The one sentence the creative says. Two creatives with the same message are one concept. */
  message?: string
}

/** What an angle's `data` may hold. All optional: an angle with none is simply not yet described. */
export type AngleData = {
  /** Strategic family, by key of ANGLE_FAMILIES. */
  family?: string
  /** The numbered topics of the library brief this angle covers. */
  covers?: number[]
  /** The patient question or objection it answers, in the patient's words. */
  question?: string
  rationale?: string
  /** 'emotional', 'rational' or 'both': the mechanism the message relies on. */
  mechanism?: 'emotional' | 'rational' | 'both'
  /** What must be true or shown before a claim under this angle may run. */
  proof?: string
  /** Clinical facts the message depends on, in words (the verified facts are in `requires`). */
  clinical?: string
  formats?: string[]
  /** Example content structures, as short outlines. */
  structures?: string[]
  funnel?: (keyof typeof FUNNEL_STAGES)[]
  cta?: (keyof typeof CTA_TYPES)[]
  landing?: string
  /** Knowledge item codes this angle draws on. */
  sources?: string[]
  /** Meta Ad Library ids of observed advertisements that used this angle. Observation, not endorsement. */
  research?: string[]
  /** Trademark and compliance limits specific to the angle. */
  compliance?: string
  /** Codes of angles or concepts that overlap, so that nobody builds the same thing twice. */
  related?: string[]
}

export const ANGLE_FAMILIES: Record<string, { label: string; about: string }> = {
  self: { label: 'Personal change and self-investment', about: 'What treatment means to the person: ease, self-expression, a decision made for oneself, a meaningful date.' },
  life: { label: 'Fit with everyday life', about: 'Discretion, routine, eating, hygiene, comfort and what treatment asks of the patient day to day.' },
  adult: { label: 'Orthodontics in adulthood', about: 'Starting later, teeth that move over the years, treatment after earlier treatment, retention.' },
  family: { label: 'Parents, children and teenagers', about: 'When an assessment makes sense, what it involves, and what a teenager\'s treatment asks of a family. The parent is always the person addressed.' },
  trust: { label: 'Clinical trust and provider choice', about: 'Who plans the treatment, suitability, supervision, real patients, the clinic nearby.' },
  technology: { label: 'Technology and planning', about: 'Scanning, digital planning and simulation, explained as tools for understanding, never as promises.' },
  clarity: { label: 'Clarity: options, process and questions', about: 'Comparisons, myths, the consultation, duration, common questions, low-commitment first steps.' },
  value: { label: 'Cost and value', about: 'What the price depends on, what is included, how payment can be organised.' },
}

const first = <T,>(a: T[] | undefined): T | null => (a && a.length ? a[0] : null)

/**
 * The twelve dimensions for one concept, read from where each already lives.
 * A dimension nobody has filled in is null: "not classified" is an honest
 * answer and nothing is guessed.
 */
export function classify(
  concept: Pick<Concept, 'id' | 'personas' | 'motivations' | 'objections' | 'formats' | 'awareness' | 'cta'> & { taxonomy?: ConceptTaxonomy | null; iteration_of?: string | null },
  primaryAngle: (Pick<Angle, 'code'> & { data?: AngleData | null }) | null,
) {
  const t = concept.taxonomy ?? {}
  return {
    motivation: first(concept.motivations),
    objection: first(concept.objections),
    message: t.message ?? null,
    offer: t.offer ?? null,
    proof: t.proof ?? null,
    story: t.story ?? null,
    visual: t.visual ?? null,
    formats: concept.formats ?? [],
    funnel: t.funnel ?? [],
    cta: t.cta ?? null,
    family: primaryAngle?.data?.family ?? null,
    angle: primaryAngle?.code ?? null,
    iteration_of: concept.iteration_of ?? null,
  }
}

type Classified = ReturnType<typeof classify>

/** The dimensions a viewer experiences as a different idea. Format and visual treatment are deliberately not among them. */
const IDEA_DIMENSIONS = ['motivation', 'objection', 'message', 'offer', 'proof', 'story', 'angle'] as const

/**
 * Whether two classified creatives are different concepts, and why.
 *
 * - An iteration of the other (or of the same parent) is never distinct.
 * - With every idea dimension equal, a difference only in format or visual
 *   treatment is a "format variation": tracked, and not a new concept.
 * - Otherwise the dimensions that differ are returned. One differing
 *   dimension is enough: the judgement of whether it is a meaningful
 *   difference stays with a person, which is why the reasons are listed.
 * - Dimensions nobody classified cannot make two concepts distinct.
 */
export function compareConcepts(a: Classified & { id?: string }, b: Classified & { id?: string }): { relation: 'iteration' | 'format_variation' | 'same' | 'distinct' | 'unclassified'; differs: string[] } {
  if ((a.iteration_of && (a.iteration_of === b.id || a.iteration_of === b.iteration_of)) || (b.iteration_of && b.iteration_of === a.id)) {
    return { relation: 'iteration', differs: [] }
  }
  const known = IDEA_DIMENSIONS.filter((d) => a[d] !== null && b[d] !== null)
  if (known.length < 3) return { relation: 'unclassified', differs: [] }
  const differs = known.filter((d) => a[d] !== b[d])
  if (differs.length) return { relation: 'distinct', differs: [...differs] }
  const formatDiffers = a.visual !== b.visual || [...a.formats].sort().join() !== [...b.formats].sort().join()
  return { relation: formatDiffers ? 'format_variation' : 'same', differs: [] }
}

/** How many genuinely distinct concepts a set holds: iterations and format variations fold into the concept they vary. */
export function countDistinct(items: (Classified & { id: string })[]): { distinct: number; folded: number; unclassified: number } {
  const kept: (Classified & { id: string })[] = []
  let folded = 0
  let unclassified = 0
  for (const item of items) {
    const relations = kept.map((k) => compareConcepts(item, k).relation)
    if (relations.some((r) => r === 'iteration' || r === 'format_variation' || r === 'same')) { folded++; continue }
    if (IDEA_DIMENSIONS.filter((d) => item[d] !== null).length < 3) unclassified++
    kept.push(item)
  }
  return { distinct: kept.length, folded, unclassified }
}
