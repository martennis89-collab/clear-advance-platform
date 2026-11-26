/**
 * The master knowledge library.
 *
 * Two kinds of entry live here and the difference is the point. An entry that
 * restates the method the agency itself set down is an operating rule and loads
 * approved. Anything that elaborates, teaches or explains beyond that is the
 * author's reading of the method: it loads as a draft, classed as an internal
 * hypothesis, until a person approves it. Nothing here is presented as a Meta
 * requirement, and no official source has been verified.
 */
import type { SeedKnowledge } from '../service.ts'
import { PRODUCTION_STANDARD } from '../brief.ts'

/** Restates the agency's own stated method: loaded approved. */
const rule = (code: string, title: string, body: string, category: string, tags: string[] = []): SeedKnowledge =>
  ({ code, title, body, category, tags, evidence_class: 'operating_rule', confidence: 'high', approved: true })

/** An elaboration written to teach or explain: a draft until someone approves it. */
const draft = (code: string, title: string, body: string, category: string, tags: string[] = []): SeedKnowledge =>
  ({ code, title, body, category, tags, evidence_class: 'internal_hypothesis', confidence: 'medium', approved: false })

const NOT_META = 'This is a ClearAdvance operating rule. It is not a published Meta requirement and is not presented as one.'

export const KNOWLEDGE: SeedKnowledge[] = [
  // ------------------------------------------------ Patient Acquisition Engine
  rule('K-PAE-01', 'Patient Acquisition Engine: overview',
    'The Patient Acquisition Engine is the agency\'s method. It has six stages - Discover, Differentiate, Attract, Qualify, Convert, Improve - and it is a closed loop: what is learned in Improve feeds the next round of Discover. The objective is not leads. It is relevant patients who attend and, where clinically appropriate, proceed with treatment.',
    'framework', ['pae', 'method']),
  rule('K-PAE-02', 'PAE stage 1: Discover',
    'Understand the market, the competitors, patient motivations and objections, and the clinic\'s existing campaign data before proposing anything.',
    'framework', ['pae', 'discover']),
  rule('K-PAE-03', 'PAE stage 2: Differentiate',
    'Build compelling, credible offers from the clinic\'s real strengths. An offer is made of true facts about the clinic; nothing is invented to make it stronger.',
    'framework', ['pae', 'differentiate', 'offer']),
  rule('K-PAE-04', 'PAE stage 3: Attract',
    'Produce diverse advertising concepts matched to different patient motivations and levels of awareness.',
    'framework', ['pae', 'attract', 'creative']),
  rule('K-PAE-05', 'PAE stage 4: Qualify',
    'Educate people and capture relevant enquiries through treatment-specific landing pages, qualification flows and AI assistants.',
    'framework', ['pae', 'qualify']),
  rule('K-PAE-06', 'PAE stage 5: Convert',
    'Turn enquiries into attended consultations through structured follow-up, booking, reminders and a defined consultation process.',
    'framework', ['pae', 'convert']),
  rule('K-PAE-07', 'PAE stage 6: Improve',
    'Use advertising performance together with actual commercial outcomes from the clinic to improve every earlier stage. This closes the loop.',
    'framework', ['pae', 'improve']),

  // ------------------------------------------------- Andromeda operating rules
  rule('K-AND-01', 'Prioritise genuinely diverse concepts', `Creative diversity comes first: a campaign should carry concepts that are genuinely different ideas. ${NOT_META}`, 'advertising_rule', ['andromeda', 'diversity']),
  rule('K-AND-02', 'Explore different dimensions', `Explore different motivations, personas, offers, awareness levels, messages, formats and visual approaches. ${NOT_META}`, 'advertising_rule', ['andromeda', 'diversity']),
  rule('K-AND-03', 'Superficial variations are not strategic diversity', `A changed colour, crop, background or button is a design variation of one concept. It does not count as a different concept. ${NOT_META}`, 'advertising_rule', ['andromeda', 'diversity']),
  rule('K-AND-04', 'Consolidated campaign structures where appropriate', `Prefer consolidated campaign structures where they are appropriate for the client. ${NOT_META}`, 'advertising_rule', ['andromeda', 'structure']),
  rule('K-AND-05', 'Avoid unnecessary audience fragmentation', `Do not split audiences into many small ad sets without a reason. ${NOT_META}`, 'advertising_rule', ['andromeda', 'structure']),
  rule('K-AND-06', 'Broad or Advantage+ targeting where appropriate', `Use broad or Advantage+ targeting where appropriate. ${NOT_META}`, 'advertising_rule', ['andromeda', 'targeting']),
  rule('K-AND-07', 'Preserve geographic and eligibility constraints', `Broad does not mean unbounded: keep the geographic and eligibility constraints a local clinic needs. ${NOT_META}`, 'advertising_rule', ['andromeda', 'targeting']),
  rule('K-AND-08', 'Match creative volume to budget and delivery', `The number of active creatives should match the budget and the delivery it can support. ${NOT_META}`, 'advertising_rule', ['andromeda', 'budget']),
  rule('K-AND-09', 'Do not apply enterprise testing practice blindly', `Testing practices designed for enterprise budgets are not applied blindly to small local clinics. ${NOT_META}`, 'advertising_rule', ['andromeda', 'testing']),
  rule('K-AND-10', 'Diversity is not quantity', `More advertisements are not more diversity. Diversity is measured in distinct ideas. ${NOT_META}`, 'advertising_rule', ['andromeda', 'diversity']),
  rule('K-AND-11', 'Evaluate meaningful delivery before judging', `A creative is judged only after it has had meaningful delivery. ${NOT_META}`, 'advertising_rule', ['andromeda', 'evaluation']),
  rule('K-AND-12', 'Use business outcomes, not only CPL', `Judge by business outcomes - qualified enquiries, bookings, attendance, treatment starts - not by cost per lead alone. ${NOT_META}`, 'advertising_rule', ['andromeda', 'evaluation']),
  rule('K-AND-13', 'No arbitrary universal refresh schedules', `Creative is not replaced on a fixed universal schedule. It is replaced for a reason. ${NOT_META}`, 'advertising_rule', ['andromeda', 'optimisation']),
  rule('K-AND-14', 'No arbitrary universal budget-scaling percentages', `Budgets are not scaled by a fixed universal percentage. ${NOT_META}`, 'advertising_rule', ['andromeda', 'budget']),
  rule('K-AND-15', 'Preserve promising creatives while testing new concepts', `A promising creative keeps running while new concepts are tested beside it. ${NOT_META}`, 'advertising_rule', ['andromeda', 'optimisation']),
  rule('K-AND-16', 'Delivery observations are not causal evidence', `What the platform chose to deliver is an observation. It is not causal, experimental evidence that one creative is better than another. ${NOT_META}`, 'advertising_rule', ['andromeda', 'evaluation']),
  {
    code: 'K-AND-90', title: 'Meta official documentation references (to be added and reviewed)',
    body: 'Official Meta sources for the operating principles above must be added to this entry and reviewed by a person. None has been verified in this library. No numerical Andromeda requirement (number of creatives, refresh interval, budget threshold or similar) is claimed anywhere in this library. Until sources are added and reviewed, the principles stand only as ClearAdvance operating rules.',
    category: 'advertising_rule', tags: ['andromeda', 'sources'], evidence_class: 'official_documentation', confidence: 'low', approved: false,
  },

  // ---------------------------------------------------------- offer engineering
  {
    code: 'K-OFF-01', title: 'The value equation',
    body: 'Perceived value rises with the desired outcome and with the perceived likelihood of achieving it, and falls with the time delay before the outcome and with the effort and sacrifice required. Used as a lens for examining an offer, not as a formula to compute.',
    category: 'offer', tags: ['offer', 'value-equation'], source: 'Alex Hormozi, $100M Offers (value equation)', evidence_class: 'external_expert', confidence: 'medium', approved: false,
  },
  rule('K-OFF-02', 'Ethical dental adaptation of the value equation',
    'Every offer is evaluated with nine questions: What does the patient want to achieve? What creates confidence? What uncertainty prevents action? What effort is required? How easy is the first step? Is pricing or financing shown? What does the consultation include? What differentiates the clinic? How are the claims substantiated? Never manufacture clinical guarantees, false scarcity, fake urgency or misleading promises to raise perceived value.',
    'offer', ['offer', 'ethics']),

  // -------------------------------------------------- customer understanding
  rule('K-CUS-01', 'Customer understanding principles',
    '1. Understand the ideal customer. 2. Identify genuine problems. 3. Understand motivations. 4. Understand barriers to action. 5. Use the customer\'s own language. 6. Educate before asking for commitment. 7. Build trust. 8. Demonstrate expertise. 9. Match messaging to awareness. 10. Give a clear next step. 11. Learn from actual behaviour. Note: these are general principles of customer understanding; no formal proprietary "MentorMax" methodology is asserted.',
    'principle', ['customer', 'research']),

  // ----------------------------------------------------------------- awareness
  rule('K-AWR-01', 'Awareness framework',
    'Five levels: 1 Unaware, 2 Problem aware, 3 Solution aware, 4 Product aware, 5 Ready to act. Awareness is a property of a message and is used to check that a campaign speaks to more than one level. Do not automatically create a separate campaign for each level.',
    'awareness', ['awareness']),

  // ------------------------------------------------------------------- testing
  rule('K-TST-01', 'Testing framework',
    'Three primary categories of test: concept (a different idea), execution (the same idea made differently) and offer. Further categories: hook, format, landing page, audience, call to action, follow-up, booking and qualification. Every experiment has: hypothesis, objective, primary metric, secondary metrics, baseline, budget, start date, review date, decision rule, result, confidence, learning and next action. An experiment is recorded as observational or controlled, and an observational result is never described as an A/B test.',
    'testing_methodology', ['testing', 'experiments']),

  // -------------------------------------------------------------- architecture
  rule('K-ARC-01', 'Default Meta campaign architecture for local dental lead generation',
    'One campaign per treatment and objective where appropriate. Leads objective. A dedicated landing page. An eligible website conversion event. A broad local audience within the geographic and eligibility constraints. Advantage+ placements where appropriate. One consolidated ad set. Multiple genuinely distinct concepts. A budget appropriate to that number of concepts. Creative enhancements reviewed before they are allowed. Retargeting only where justified and permitted. No separate ad set per angle by default. This is the agency\'s default structure, not a published Meta requirement; check objective, placement and targeting names against the platform as it currently is.',
    'campaign_architecture', ['meta', 'structure']),

  // -------------------------------------------------------------------- budget
  rule('K-BUD-01', 'Budget heuristics for active concepts',
    'Monthly budget to number of active concepts: €400 → 3-4; €500 → 4-5; €750 → 4-6; €1,000 → 5-8; €1,500 → 6-10; €3,000 → 8-15. These are internal planning heuristics, not Meta requirements. They are a starting point to be adjusted by actual delivery.',
    'budget_rule', ['budget', 'heuristic']),

  // -------------------------------------------------------------- optimisation
  rule('K-OPT-01', 'Optimisation decision rules',
    'Insufficient delivery → investigate delivery before judging the creative. Cheap leads of poor quality → review message, offer and qualification. Good quality but poor booking → review follow-up. Strong bookings but weak attendance → review reminders and expectations. Attended but low acceptance → review offer alignment, suitability and the consultation. Meaningful spend with poor outcomes → pause or replace the execution. A concept that performs → test more executions of it without discarding the winner.',
    'optimization_rule', ['optimisation', 'decisions']),
  rule('K-OPT-02', 'Optimisation anti-rules',
    'There is no "kill after 48 hours" rule. There is no "always increase budget by 20%" rule. There is no "replace every 7 days" rule. Decisions follow evidence and a stated reason, never a universal timer or percentage.',
    'optimization_rule', ['optimisation', 'anti-rules']),

  // ---------------------------------------------------------------- production
  rule('K-PRD-01', 'Higgsfield production standard',
    `The master creative production instruction, given with every brief:\n${PRODUCTION_STANDARD}\n\nSupported formats: static image 4:5 and 1:1, vertical video 9:16, doctor-led video, UGC-style video, educational graphic, product visualisation, animated typography, authentic clinic footage, lifestyle imagery and carousel. AI actors are never presented as patients.`,
    'production_standard', ['higgsfield', 'production']),

  // ----------------------------------------------------------------- reporting
  rule('K-REP-01', 'Reporting standard: the nine questions a client report answers',
    'A client report answers, in this order: 1. How much was invested? 2. How many enquiries were generated? 3. How many were qualified? 4. How many consultations were booked? 5. How many consultations were attended? 6. How many patients proceeded with treatment, where known? 7. What did we learn? 8. What is the current bottleneck? 9. What are we changing next? Every rate names what it is a share of; a zero denominator is shown as a dash; forecasts are labelled as forecasts; the source of each figure (manual, import, sync) is shown. A report is approved by a person before it is shared and is never sent automatically.',
    'reporting_standard', ['reporting']),

  // ---------------------------------------------------------------- compliance
  rule('K-CMP-01', 'Creative compliance checklist',
    'Before approval every creative is checked for: no guaranteed outcome; no fabricated testimonial, qualification, patient experience or clinical result; no language implying knowledge of the viewer\'s personal health condition; clinically accurate anatomy and equipment; AI actors not presented as patients; patient imagery only with documented consent; prices, financing and qualifications only as verified for the clinic; no fear language and no false urgency or scarcity; natural Bulgarian; brand consistency; rights to every asset confirmed.',
    'compliance_rule', ['compliance', 'creative']),
  rule('K-CMP-02', 'Privacy: no patient data to advertising platforms',
    'No patient-level data is sent to an advertising platform from the Marketing OS. Hashing an identifier does not make sharing it permissible. The Marketing OS works with counts only.',
    'compliance_rule', ['privacy']),

  // ---------------------------------------------------------------------- SOPs
  draft('K-SOP-01', 'How to produce a creative end to end',
    '1. Open the client and the treatment and look at the coverage matrix: which angles have nothing live? 2. Pick an angle and a concept that is "applicable" for this client; if it says "requires review", verify the missing fact first. 3. Choose the hook and, if needed, an approved offer. 4. Create the brief; the OS assembles the concept, hook, brand rules, approved and prohibited claims and the production standard. 5. Send the production prompt to Higgsfield (or the producer) and record the resulting asset against the brief. 6. Run the compliance checklist on the asset; request revision or approve. 7. Add the approved asset to a campaign as an ad, named by the naming convention. 8. After publishing, confirm delivery: "published" is not "delivering". 9. Attach the ad to an experiment if it is part of a test.',
    'sop', ['sop', 'production']),
  draft('K-SOP-02', 'How to read the coverage matrix',
    'Rows are angles, columns are awareness levels or formats. Each cell carries three separate statuses that must not be merged: operational (how far the work has got, from not planned to active delivery), evidence (what we know, from untested to validated) and applicability (whether this client can use it). An empty row is a motivation the clinic is not speaking to. Many cells in one row with none elsewhere is quantity without diversity. Look first for applicable angles that are untested, then for promising concepts with only one execution.',
    'sop', ['sop', 'matrix']),
  draft('K-SOP-03', 'How to evaluate an experiment',
    'Open the experiment on its review date, not before. Check delivery first: if a variant has not had meaningful delivery the result is "insufficient data", whatever the numbers look like. Read the primary metric against the decision rule written before launch. Then read quality: qualified, booked and attended counts from the CRM. Name the confounders (budget changes, seasonality, landing-page edits). Choose an evidence status honestly - inconclusive is a valid result. Write the learning in one sentence, say when it does not apply, and record the next action. If the design was observational, say so and do not call it an A/B test.',
    'sop', ['sop', 'experiments']),
  draft('K-SOP-04', 'How to run the Monday review',
    'For each active client: 1. Delivery - is every published ad delivering, and is spend on plan? 2. Funnel - enquiries, qualified, booked, attended for the last 7 and 28 days, each rate with its denominator. 3. Apply the optimisation decision rules to the weakest stage. 4. Experiments due for review this week. 5. Open opportunities and overdue tasks. Write down each decision and its reason. If nothing needs changing, record "no change" - do not force a campaign change just because the review exists.',
    'sop', ['sop', 'weekly']),
  draft('K-SOP-05', 'How to verify a clinic fact before using it',
    'Concepts and offers list the facts they need (financing, pricing, children, teens, scanner, clinician credentials, clinic media, patient consent, case studies, and - for the agency\'s own advertising - whether the AI patient assistant or AI operations are live for clients). Ask the clinic for the fact in writing, record who confirmed it and when, and add it to the client\'s verified facts. Until then the concept stays "requires review". Never infer a fact from a website or from another clinic.',
    'sop', ['sop', 'verification']),
  draft('K-GLO-01', 'Glossary: delivery metrics (CPM, CTR, CPC)',
    'Impressions: times an ad was shown. Reach: people who saw it at least once. CPM: cost per 1,000 impressions (spend ÷ impressions × 1,000). CTR: clicks as a share of impressions. CPC: spend ÷ clicks. Landing-page view: roughly, a click after which the page loaded; the exact definition of this and of every other platform metric is the platform\'s own and is checked in its current documentation, not taken from this glossary. These describe attention and cost of attention; none of them describes a patient.',
    'sop', ['glossary', 'metrics']),
  draft('K-GLO-02', 'Glossary: funnel metrics (CPL, qualified lead, booking and attendance rates)',
    'Lead (enquiry): a person who submitted the form or asked the assistant for a consultation. CPL: spend ÷ leads. Qualified lead: an enquiry the clinic confirmed as relevant; qualified rate is a share of leads. Booking rate: booked as a share of qualified. Attendance rate: attended as a share of booked. Acceptance rate: started treatment as a share of attended. Cost per attended consultation: spend ÷ attended. A rate with a zero denominator is shown as a dash, and a rate on a handful of cases is read as a count, not a percentage.',
    'sop', ['glossary', 'metrics']),
  draft('K-GLO-03', 'Glossary: angle, concept, hook, brief, asset, ad, experiment',
    'Angle: the strategic reason a patient may engage. Concept: one specific creative idea expressing an angle. Hook: the opening message of a concept. Brief: an execution - one concept, hook, format and offer for one client. Asset: an image, video or other file. Ad: the published advertising entity that carries an asset. Experiment: the structured evaluation of one or more of these. Changing the hook or format of a concept is a new execution, not a new concept.',
    'sop', ['glossary', 'vocabulary']),
]
