import type { SeedPlaybook } from './service.ts'

/**
 * Words that are only true of some clinics.
 *
 * "Ортодонт" is a specialist title: a dentist who provides aligner treatment
 * is not necessarily one. "Invisalign" is a brand a clinic may use only as a
 * provider. A scanner, financing, a named qualification: each is a fact about
 * one clinic, and copy that states it is a claim on that clinic's behalf.
 *
 * So each such wording is tied to a verified fact (the same list a client's
 * profile is ticked against), and content that uses the wording is held for a
 * client until the fact is verified - by the mechanism that already holds a
 * financing concept until financing is verified. Nothing here rewrites copy
 * and nothing here approves it: it only decides which fact a text depends on.
 *
 * One table, read in three places: when the library is loaded (so the stored
 * `requires` of every angle and concept includes what its wording implies),
 * when a brief is written (so a hook someone typed is checked too), and in the
 * copy hints a reviewer sees.
 */

export interface TerminologyRule {
  /** The verified-fact key in REQUIRE_LABELS that makes this wording usable. */
  fact: string
  /** What the wording is, for a person. */
  what: string
  /** Wording that needs no fact, offered to whoever is rewording. A suggestion, never applied by code. */
  neutral: string
  pattern: RegExp
}

// \p{L} lookarounds, because \b does not see Cyrillic letters as word characters.
const word = (source: string) => new RegExp(`(?<![\\p{L}])(?:${source})(?![\\p{L}])`, 'iu')

export const TERMINOLOGY: TerminologyRule[] = [
  {
    fact: 'orthodontist',
    what: 'the professional title „ортодонт“',
    neutral: '„лекар“, „лекуващият лекар“ or „дентален лекар“',
    // The title in its forms. Not „ортодонтско лечение“, „ортодонтски преглед“ or „ортодонтия“, which name the field.
    pattern: word('ортодонт(?:ът|а|и|ите|ка|ката|ки|ките|у)?|orthodontists?'),
  },
  {
    fact: 'invisalign_provider',
    what: 'the Invisalign brand name',
    neutral: '„прозрачни алайнери“',
    pattern: word('invisalign|инвизилайн|инвизалайн'),
  },
  {
    fact: 'clinician_credentials',
    what: 'a named qualification or length of experience',
    neutral: 'describe the care without naming a qualification',
    pattern: /сертифициран|дипломиран|специалист\s+по\s|специализира(?:н|л)|години\s+опит|годишен\s+опит|certified|board[- ]certified|specialist\s+in\s|years\s+of\s+experience/iu,
  },
  {
    fact: 'scanner',
    what: 'digital scanning',
    neutral: '„дигитално планиране“ only if the clinic plans digitally; otherwise leave it out',
    pattern: /скенер|сканиране|сканираме|интраорал|3d\s*скан|scanner|intraoral|digital\s+scan/iu,
  },
  {
    fact: 'financing',
    what: 'payment by instalments or financing',
    neutral: '„обсъди възможностите за плащане в клиниката“',
    pattern: /лизинг|разсрочен|на\s+вноски|месечн[аи]\s+вноск|финансиране|instal+ments?|financing|payment\s+plan/iu,
  },
]

/** The verified facts a text depends on, in table order. */
export function requiredFacts(...texts: (string | null | undefined)[]): string[] {
  const text = texts.filter(Boolean).join('\n')
  if (!text) return []
  return TERMINOLOGY.filter((rule) => rule.pattern.test(text)).map((rule) => rule.fact)
}

/** For the copy hints: what in this text needs a verified fact, and what to write if it is not. */
export function terminologyHints(text: string): string[] {
  return TERMINOLOGY.filter((rule) => rule.pattern.test(text)).map((rule) => `Uses ${rule.what}: allowed only for a client with that fact verified. Otherwise ${rule.neutral}.`)
}

const union = (a: string[] | undefined, b: string[]): string[] | undefined => {
  const all = [...new Set([...(a ?? []), ...b])]
  return all.length ? all : undefined
}

/**
 * A playbook with every angle's and concept's `requires` widened by what its
 * own advertising copy says. Only the copy a patient would read is scanned:
 * hooks, primary text, headline and call to action. Internal notes may say
 * "orthodontist" freely.
 */
export function withTerminology(playbook: SeedPlaybook): SeedPlaybook {
  return {
    ...playbook,
    angles: playbook.angles.map((angle) => ({
      ...angle,
      requires: union(angle.requires, requiredFacts(angle.example_hook)),
      concepts: angle.concepts.map((concept) => ({
        ...concept,
        requires: union(concept.requires, requiredFacts(concept.primary_text, concept.headline, concept.cta, ...concept.hooks.map((h) => h.text))),
      })),
    })),
  }
}
