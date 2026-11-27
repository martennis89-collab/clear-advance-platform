/**
 * Competitor advertising observed in the Meta Ad Library on 25 November 2026.
 *
 * These are research records, loaded into the same table a person saves
 * research to (`mkt_research`), and recognised by platform and Library id so
 * that loading twice, or importing the workbook afterwards, adds nothing.
 *
 * Where they come from: research notes Martin supplied on 27 November 2026,
 * summarising the workbook "ClearAdvance_Meta_Ad_Research.xlsx". The workbook
 * was not available when this was written, so each record holds exactly what
 * the notes hold: advertiser, market, the angle and the offer as described,
 * and the Library id. Copy, headline, call to action, format and run dates
 * were not supplied and are left empty. Nothing was filled in from memory, no
 * image is stored or described, and whether an advertisement still runs is
 * recorded as unknown.
 *
 * `angles` names the master angles a record relates to. That is a
 * cross-reference for browsing. It does not say the angle works, and a
 * competitor's price or offer is never a proposal for a client.
 */
import type { SeedResearch } from '../service.ts'

const OBSERVED = '2026-11-25'
const EVIDENCE = 'User-provided research notes dated 25 November 2026 (summary of the workbook ClearAdvance_Meta_Ad_Research.xlsx; the workbook itself was not available).'
const LIMITS = 'Observed on 25 November 2026; not known to be running now. That it ran says nothing about whether it worked or is profitable. Described from notes, not from the advertisement itself: copy, creative, call to action and dates were not supplied. A competitor\'s price or offer is theirs and is never attributed to, or proposed for, a client.'

const ad = (id: string, advertiser: string, country: string, angle: string, offer: string | null, angles: string[], extra: Partial<SeedResearch> = {}): SeedResearch => ({
  external_ad_id: id, advertiser, country, platform: 'meta', treatment: 'INV', kind: 'competitor_ad', observed: OBSERVED,
  // The Library's public address for one advertisement, built from its id. Not opened.
  source_url: `https://www.facebook.com/ads/library/?id=${id}`,
  angle_note: angle, offer, angles, evidence: EVIDENCE, verification: 'Not verified against the Ad Library or the workbook', limitations: LIMITS, ...extra,
})

export const RESEARCH: SeedResearch[] = [
  // ---------------------------------------------------------------- Bulgaria
  ad('2180941922811212', 'Medical Dent Ortho', 'Bulgaria', 'Price transparency with instalments, digital scan and simulation.', 'A published price and payment by instalments, with scan and simulation, as described in the notes. The figures were not supplied.', ['INV-A07', 'INV-A04']),
  ad('1497268142257922', 'Medical Dent Ortho', 'Bulgaria', 'Price transparency with instalments, digital scan and simulation (second advertisement of the same advertiser).', 'As above; how the two advertisements differ was not supplied.', ['INV-A07', 'INV-A04']),
  ad('1677309610770881', 'Kobakova Dental & Beauty', 'Bulgaria', 'A paid first visit as the offer.', 'A paid first-visit offer, as described in the notes. The price and what it includes were not supplied.', ['INV-A10', 'INV-A07']),
  ad('3139750109553452', 'Dental Vision by Dr Shiekova', 'Bulgaria', 'Treatment choices and a comparison of appliances.', null, ['INV-A06']),
  ad('1080732701546498', 'Charani Clinic', 'Bulgaria', 'Education for parents on orthodontic timing.', null, ['INV-A03']),
  ad('1557186406171510', 'Aligner Center Dr Misova', 'Bulgaria', 'Clinician experience and provider credibility.', null, ['INV-A05']),
  ad('1718946359793760', 'Anton Petev Dental Center', 'Bulgaria', 'Local access, digital scanning, simulation, instalments and a five-question quiz.', 'Instalments and a five-question quiz, as described in the notes. Terms were not supplied.', ['INV-A21', 'INV-A04', 'INV-A07', 'INV-A24'],
    { kind: 'note', notes: 'NOT a competitor: this is a client\'s own advertisement (Haskovo), recorded as the existing baseline before any new work. It is held with the research so the baseline sits beside what others ran. It says nothing about what the client has verified: the client\'s scanner, financing and provider status are confirmed on its profile, not here.' }),
  // ----------------------------------------------------------------- Romania
  ad('1556438895976053', 'Northo', 'Romania', 'Daily convenience.', null, ['INV-A02', 'INV-A18']),
  ad('2244735269608980', 'Northo', 'Romania', 'Clinician experience.', null, ['INV-A05']),
  ad('1641262803639943', 'Northo', 'Romania', 'Function, hygiene and digital planning.', null, ['INV-A09', 'INV-A18', 'INV-A04']),
  // ---------------------------------------------------------- United Kingdom
  ad('1468314728534227', 'Banning Dental & Skin Clinique', 'United Kingdom', 'A published all-inclusive package: price and what it includes.', 'An all-inclusive package with a published price and list of inclusions, as described in the notes. The figures were not supplied.', ['INV-A07']),
]
