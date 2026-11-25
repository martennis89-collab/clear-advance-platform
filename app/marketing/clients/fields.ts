/**
 * The questions a client record answers, in one place, so the onboarding
 * wizard and the profile tab ask exactly the same things and store them under
 * exactly the same keys. Free-text answers live in `mkt_clients.profile`
 * (snake_case keys, string values); the brand keys are the ones the brief
 * builder reads and must not be renamed.
 */

export interface FieldDef { key: string; label: string; hint?: string; long?: boolean }

export const PROFILE_IDENTITY: FieldDef[] = [
  { key: 'website', label: 'Website' },
  { key: 'location', label: 'Location', hint: 'City and address of the practice.' },
  { key: 'service_area', label: 'Service area', hint: 'Where patients realistically travel from.' },
  { key: 'languages', label: 'Languages', hint: 'Languages the clinic serves patients in.' },
]

// Read by buildBrief in lib/marketing/brief.ts under these exact keys.
export const BRAND_FIELDS: FieldDef[] = [
  { key: 'logo_note', label: 'Logo', hint: 'Where the files are and how the logo may be used.', long: true },
  { key: 'colors', label: 'Colours', hint: 'Names and hex values.', long: true },
  { key: 'typography', label: 'Typography', long: true },
  { key: 'tone', label: 'Tone of voice', long: true },
  { key: 'visual_style', label: 'Visual style', long: true },
  { key: 'do_not', label: 'Things to avoid', long: true },
]

export const PROFILE_CLINICAL: FieldDef[] = [
  { key: 'clinicians', label: 'Clinicians and verified qualifications', hint: 'One per line. Record only what the clinic has shown evidence for.', long: true },
  { key: 'clinical_capabilities', label: 'Clinical capabilities', long: true },
  { key: 'equipment', label: 'Equipment', long: true },
]

export const PROFILE_COMMERCIAL: FieldDef[] = [
  { key: 'commercial_objectives', label: 'Commercial objectives', long: true },
  { key: 'consultation_process', label: 'Consultation process', hint: 'What happens, how long it takes, what it costs.', long: true },
  { key: 'offers', label: 'Offers', long: true },
  { key: 'pricing', label: 'Pricing', long: true },
  { key: 'financing', label: 'Financing', long: true },
  { key: 'patient_capacity', label: 'Patient capacity', hint: 'How many new consultations the clinic can take in a month.', long: true },
]

export const PROFILE_CHANNELS: FieldDef[] = [
  { key: 'social_profiles', label: 'Social profiles', hint: 'One link per line.', long: true },
  { key: 'landing_pages', label: 'Landing page URLs', hint: 'One per line.', long: true },
  { key: 'existing_campaigns', label: 'Existing campaigns and creatives', hint: 'What is already running or has run, to be reconciled.', long: true },
  { key: 'follow_up_responsibilities', label: 'Follow-up responsibilities', hint: 'Who rings new enquiries, and how quickly.', long: true },
  { key: 'reporting_preferences', label: 'Reporting preferences', long: true },
]

export const STEPS: [number, string][] = [
  [1, 'Identity'], [2, 'Brand'], [3, 'Clinical'], [4, 'Commercial'], [5, 'Channels'], [6, 'Treatments'], [7, 'Review'],
]
export const LAST_STEP = 7

export const WORDING_FIELDS: [string, string][] = [
  ['idea', 'Idea'],
  ['primary_text', 'Primary text'],
  ['headline', 'Headline'],
  ['visual', 'Visual'],
  ['core_message', 'Core message'],
]

export const SCORE_FIELDS: [string, string][] = [
  ['outcome_clarity', 'Outcome clarity'],
  ['credibility', 'Credibility'],
  ['low_delay', 'Low delay'],
  ['low_effort', 'Low effort'],
  ['substantiation', 'Substantiation'],
]

export interface KnownClient {
  code: string
  name: string
  kind: 'clinic' | 'internal'
  /** What an existing organisation's name must contain to be this client. Null: never linked. */
  match: string | null
  terms?: { retainer: number; fee_per_booking: number; monthly_budget: number; currency: string }
}

/**
 * The clients the agency already has. Only names, codes and - for one of them -
 * the commercial terms as they were told to us, which are loaded unconfirmed.
 * No status, result or performance is assumed for any of them.
 */
export const KNOWN_CLIENTS: KnownClient[] = [
  { code: 'SNAP', name: 'SNAP Dental', kind: 'clinic', match: 'snap' },
  { code: 'DIAMOND', name: 'Diamond Clinic', kind: 'clinic', match: 'diamond' },
  { code: 'PETEV', name: 'Dr Anton Petev Dental Center', kind: 'clinic', match: 'petev', terms: { retainer: 100, fee_per_booking: 25, monthly_budget: 450, currency: 'EUR' } },
  { code: 'CA', name: 'ClearAdvance', kind: 'internal', match: null },
]

export interface OrgRow { id: string; slug: string; name: string; currency: string; status: string }

/**
 * Which organisation a known client is, if exactly one fits and nobody else is
 * linked to it. Anything less certain is left for a person to choose.
 */
export function matchOrganisation(orgs: OrgRow[], needle: string | null, linked: (string | null)[]): { org: OrgRow | null; note: string } {
  if (!needle) return { org: null, note: 'Internal brand: not linked to an organisation.' }
  const hits = orgs.filter((o) => o.name.toLowerCase().includes(needle.toLowerCase()))
  if (hits.length === 0) return { org: null, note: 'No organisation matches by name. It will be left unlinked.' }
  if (hits.length > 1) return { org: null, note: `${hits.length} organisations match by name. It will be left unlinked; choose one in step 1.` }
  if (linked.includes(hits[0].id)) return { org: null, note: `"${hits[0].name}" is already linked to another client. It will be left unlinked.` }
  return { org: hits[0], note: `Will be linked to the existing organisation "${hits[0].name}".` }
}

const STOP = new Set(['DR', 'DENTAL', 'CLINIC', 'CENTER', 'CENTRE', 'CARE', 'THE', 'STUDIO', 'PRACTICE'])

/** A code from a name: the first distinctive word, or the surname after "Dr". A suggestion only. */
export function suggestCode(name: string, taken: string[]): string {
  const words = name.toUpperCase().replace(/[^A-Z0-9\s]/g, ' ').split(/\s+/).filter(Boolean)
  const distinctive = words.filter((w) => !STOP.has(w) && w.length >= 2)
  const base = ((words[0] === 'DR' ? distinctive.at(-1) : distinctive[0]) ?? words.join('') ?? '').slice(0, 8) || 'CLIENT'
  if (!taken.includes(base)) return base
  for (let n = 2; n < 100; n++) {
    const candidate = `${base.slice(0, 8 - String(n).length)}${n}`
    if (!taken.includes(candidate)) return candidate
  }
  return base
}
