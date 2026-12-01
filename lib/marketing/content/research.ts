/**
 * Advertising observed in the Meta Ad Library on 25 November 2026.
 *
 * These are research records, loaded into the same table a person saves
 * research to (`mkt_research`), and recognised by platform and Library id so
 * that loading twice, or importing the workbook afterwards, adds nothing.
 *
 * Where they come from: the "Live ads" worksheet of the agency's workbook
 * "ClearAdvance_Meta_Ad_Research.xlsx", in a transcription Martin supplied on
 * 27 November 2026. Each record holds what the worksheet holds: market,
 * advertiser, the date the advertisement started, the angle, the offer or
 * message, the call to action or destination, and the Library id. The file
 * itself was not opened for this library, the advertisements were not looked
 * up again, and nothing beyond the transcription was added: no advertising
 * copy, no image, no landing address, and "still running" is unknown.
 *
 * A price or package in a record is that advertiser's, on that day. It is
 * recorded as an observation. It is never a proposal, a benchmark or a claim
 * for a client, and nothing outside these research records repeats it.
 *
 * `angles` names the master angles a record relates to: a cross-reference for
 * browsing. It does not say the angle works.
 */
import type { SeedResearch } from '../service.ts'

const OBSERVED = '2026-11-25'
const EVIDENCE = 'The "Live ads" worksheet of the workbook ClearAdvance_Meta_Ad_Research.xlsx, observed on 25 November 2026, as transcribed and supplied by Martin on 27 November 2026.'
const VERIFICATION = 'Not independently reverified: a historical observation from the research workbook, not checked again against the Ad Library.'
const LIMITS = 'A historical observation of 25 November 2026; not known to be running now. That an advertisement ran, or for how long, is not evidence that it worked or is profitable. Transcribed from the research workbook, not from the advertisement: no copy or image is held. The price or offer is that advertiser\'s and is never attributed to, or proposed for, a client.'

type Extra = Partial<Pick<SeedResearch, 'kind' | 'notes' | 'format' | 'visual_note'>>
const ad = (id: string, advertiser: string, country: string, started: string, angle: string, offer: string, cta: string, angles: string[], extra: Extra = {}): SeedResearch => ({
  external_ad_id: id, advertiser, country, platform: 'meta', treatment: 'INV', kind: 'competitor_ad', observed: OBSERVED, started,
  // The Library's public address for one advertisement, built from its id. Not opened.
  source_url: `https://www.facebook.com/ads/library/?id=${id}`,
  angle_note: angle, offer, cta, angles, evidence: EVIDENCE, verification: VERIFICATION, limitations: LIMITS, ...extra,
})

export const RESEARCH: SeedResearch[] = [
  // ---------------------------------------------------------------- Bulgaria
  ad('2180941922811212', 'Medical Dent Ortho', 'Bulgaria', '2026-11-13', 'Price transparency',
    '€3,300 and €3,900 packages, three instalments or a full-payment discount; free consultation with 3D scan and simulation.', 'See details', ['INV-A07', 'INV-A04']),
  ad('1497268142257922', 'Medical Dent Ortho', 'Bulgaria', '2026-11-13', 'Price transparency',
    'The same offer as Library id 2180941922811212: €3,300 and €3,900 packages, three instalments or a full-payment discount; free consultation with 3D scan and simulation.', 'Online booking mentioned', ['INV-A07', 'INV-A04'],
    { visual_note: '45-second video version of the same offer.' }),
  ad('1677309610770881', 'Kobakova Dental & Beauty', 'Bulgaria', '2026-11-11', 'Paid first visit',
    '€35 examination, previously €70, promotion through 30 November; panoramic X-ray required; suitability explanation.', 'Learn more / contact form', ['INV-A10', 'INV-A07']),
  ad('3139750109553452', 'Dental Vision by Dr Shiekova', 'Bulgaria', '2026-04-23', 'Treatment comparison',
    'A comparison of orthodontic appliances, braces and aligners. No offer recorded.', 'Sign up', ['INV-A06'],
    { visual_note: '44-second video.' }),
  ad('1080732701546498', 'Charani Clinic', 'Bulgaria', '2026-10-16', 'Parent education',
    'The timing of a child\'s first orthodontic assessment. No offer recorded.', 'Learn more / clinic website', ['INV-A03'],
    { visual_note: '60-second excerpt from a television appearance.' }),
  ad('1557186406171510', 'Aligner Center Dr Misova', 'Bulgaria', '2026-11-20', 'Clinician experience',
    'Free consultation; clinician case volume and Invisalign provider status mentioned.', 'Telephone in copy', ['INV-A05']),
  ad('1718946359793760', 'Anton Petev Dental Center', 'Bulgaria', '2026-10-25', 'Local access',
    'Haskovo, 3D scan, possible-result simulation and instalments.', 'Five-question quiz / free telephone consultation', ['INV-A21', 'INV-A04', 'INV-A07', 'INV-A24'],
    { kind: 'note', notes: 'CLIENT BASELINE, not a competitor: this is a client\'s own advertisement (Haskovo), recorded as it stood before any new work so that the baseline sits beside what others ran. It says nothing about what the client has verified: the client\'s scanner, financing and provider status are confirmed on its profile, not here.' }),
  // ----------------------------------------------------------------- Romania
  ad('1556438895976053', 'Northo', 'Romania', '2026-07-16', 'Everyday convenience',
    'Removing aligners to eat and to clean teeth. No offer recorded.', 'Learn more / orthodontics page', ['INV-A02', 'INV-A18'],
    { visual_note: '12-second video.' }),
  ad('2244735269608980', 'Northo', 'Romania', '2026-06-26', 'Clinician experience',
    'An orthodontist speaking about experience with Invisalign treatment. No offer recorded.', 'Learn more / Invisalign page', ['INV-A05'],
    { visual_note: '52-second orthodontist-led video.', format: 'doctor_video' }),
  ad('1641262803639943', 'Northo', 'Romania', '2026-06-29', 'Function and hygiene',
    'Links crowding and hygiene; 3D planning; clinical cases. No offer recorded.', 'Sign up', ['INV-A09', 'INV-A18', 'INV-A04'],
    { visual_note: '63-second video.' }),
  // ---------------------------------------------------------- United Kingdom
  ad('1468314728534227', 'Banning Dental & Skin Clinique', 'United Kingdom', '2026-09-29', 'Inclusive package',
    '£2,700 package with refinements, whitening and retainers; free consultation, scan and X-rays, at selected practices.', 'Learn more', ['INV-A07']),
]
