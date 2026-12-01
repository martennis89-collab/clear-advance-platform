/**
 * The master library as one value, in the shape `seedLibrary` loads.
 *
 * Seeding only ever adds what is missing, so this file is the first version of
 * everything and never the current one: once a row exists, the database is the
 * truth and edits are made in the workspace.
 */
import type { SeedContent, SeedPlaybook } from '../service.ts'
import { B2B } from './b2b.ts'
import { INVISALIGN } from './invisalign.ts'
import { ANGLE_DATA, CONCEPT_TAXONOMY, INV_ANGLES, INV_ITEMS } from './invisalign-library.ts'
import { INTELLIGENCE } from './intelligence.ts'
import { RESEARCH } from './research.ts'
import { KNOWLEDGE } from './knowledge.ts'
import { PROMPTS } from './prompts.ts'
import { STARTERS } from './starters.ts'
import { withTerminology } from '../terminology.ts'

const NO_FORCING = 'Do not force a campaign change just because the task exists.'

/**
 * The Invisalign playbook as the library holds it: the twelve agency angles
 * exactly as they were, the angles and audience items added since, and the
 * structured description and classification attached to every one of them.
 * `INVISALIGN` itself is left untouched, so what was reviewed stays what was
 * reviewed.
 */
export const INVISALIGN_LIBRARY: SeedPlaybook = {
  ...INVISALIGN,
  items: [...INVISALIGN.items, ...INV_ITEMS],
  angles: [...INVISALIGN.angles, ...INV_ANGLES].map((a) => ({
    ...a,
    ...(ANGLE_DATA[a.code] ? { data: ANGLE_DATA[a.code] } : {}),
    concepts: a.concepts.map((c) => ({ ...c, ...(CONCEPT_TAXONOMY[c.code] ? { taxonomy: CONCEPT_TAXONOMY[c.code] } : {}) })),
  })),
}

export const CONTENT: SeedContent = {
  // Every angle and concept also requires the clinic facts its own wording
  // implies (the title „ортодонт“, the Invisalign name, a scanner, financing).
  playbooks: [INVISALIGN_LIBRARY, ...STARTERS, B2B].map(withTerminology),
  knowledge: [...KNOWLEDGE, ...INTELLIGENCE],
  // Observed competitor advertising (25 November 2026). Research records, never approved or selected by being loaded.
  research: RESEARCH,
  prompts: PROMPTS,
  // Treatments a clinic may offer that have no playbook yet. They exist so a
  // client's treatment can be recorded honestly as "no playbook".
  treatments: [
    { code: 'ALN', name: 'Other clear aligners', name_bg: 'Други прозрачни алайнери', sort: 110 },
    { code: 'ORT', name: 'Orthodontics', name_bg: 'Ортодонтия', sort: 120 },
    { code: 'CHO', name: "Children's orthodontics", name_bg: 'Детска ортодонтия', sort: 130 },
    { code: 'FAR', name: 'Full-arch rehabilitation', name_bg: 'Цялостно възстановяване на зъбна дъга', sort: 140 },
    { code: 'VEN', name: 'Veneers', name_bg: 'Фасети', sort: 150 },
    { code: 'WHT', name: 'Teeth whitening', name_bg: 'Избелване на зъби', sort: 160 },
    { code: 'SUR', name: 'Oral surgery', name_bg: 'Орална хирургия', sort: 170 },
    { code: 'EMG', name: 'Emergency dentistry', name_bg: 'Спешна дентална помощ', sort: 180 },
  ],
  weeklyRhythm: [
    { day: 'Monday', title: 'Campaign and CRM performance review', body: `For each active client: delivery and spend against plan, then enquiries, qualified, booked and attended from the CRM, then the optimisation decision rules on the weakest stage. Record each decision and its reason, including "no change". ${NO_FORCING}` },
    { day: 'Tuesday', title: 'Market and patient-motivation research', body: 'Record competitor advertising and pages as research items, with their limitations. Review what patients ask and object to, from counts and staff notes only, never patient-level data. Feed findings into playbook items and concept ideas.' },
    { day: 'Wednesday', title: 'Concept, hook and offer development', body: `Use the coverage matrix to find applicable angles with nothing live and promising concepts with one execution. Develop genuinely distinct concepts, hooks and offers from verified clinic facts. ${NO_FORCING}` },
    { day: 'Thursday', title: 'Creative production and QA', body: 'Turn approved briefs into assets. Run the compliance checklist on every asset; request revisions or approve. Confirm rights and, where a patient appears, documented consent.' },
    { day: 'Friday', title: 'Justified experiment launches and client updates', body: `Launch only experiments with a written hypothesis, primary metric, budget, review date and decision rule. Send client updates that say what was done, learned and planned. ${NO_FORCING}` },
    { day: 'Daily', title: 'Delivery, tracking, lead response and urgent issues', body: 'Check that published ads are delivering, that tracking is recording, that new enquiries are being answered, and deal with rejections or account issues. A daily check is a check, not a reason to edit a campaign.' },
    { day: 'Monthly', title: 'Treatment outcomes, acquisition economics and strategy review', body: `With each client: treatment starts and recorded revenue against spend and fees, what the month's experiments taught, and whether the treatment mix, budget and offers still fit. ${NO_FORCING}` },
  ],
}

export { B2B, INTELLIGENCE, INVISALIGN, KNOWLEDGE, PROMPTS, RESEARCH, STARTERS }
