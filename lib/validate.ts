import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js'
/**
 * Inbound lead validation.
 *
 * normaliseBgPhone is deliberately identical to the copy in kamborlieva-lp: the
 * landing page validates for UX, we validate because we are the system of
 * record and a landing page is not to be trusted.
 */

/**
 * Normalise a Bulgarian phone number to E.164 (+359...).
 *
 * Accepts the ways people actually type it: 0888 123 456, 359888123456,
 * 00359 888 123 456, +359-888-123-456.
 * Returns null when the result is not a plausible Bulgarian number.
 */
export function normaliseBgPhone(raw: string): string | null {
  if (!raw) return null

  let digits = raw.replace(/[^\d+]/g, '')
  if (digits.startsWith('+')) digits = digits.slice(1)
  digits = digits.replace(/\D/g, '')

  if (digits.startsWith('00359')) digits = digits.slice(5)
  else if (digits.startsWith('359')) digits = digits.slice(3)
  else if (digits.startsWith('0')) digits = digits.slice(1)

  // National significant number: 9 digits for mobile (8x xxx xxxx),
  // 8 for most landlines (e.g. Sliven 44 xxxxxx).
  if (!/^\d{8,9}$/.test(digits)) return null
  // A mobile must start 87/88/89/98/99; landlines start with an area code.
  if (digits.length === 9 && !/^[89]/.test(digits)) return null

  return `+359${digits}`
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export interface Touch {
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_content?: string
  utm_term?: string
  campaign_id?: string
  adset_id?: string
  ad_id?: string
  fbclid?: string
  gclid?: string
  wbraid?: string
  gbraid?: string
  ttclid?: string
  msclkid?: string
  landing_page?: string
  referrer?: string
  seen_at?: string
  [key: string]: unknown
}

export interface LeadPayload {
  /** Set when another system owns this enquiry, so outcomes can find it later. */
  source_system?: string
  source_lead_id?: string
  name?: unknown
  phone?: unknown
  email?: unknown
  consent_privacy?: unknown
  consent_marketing?: unknown
  event_id?: unknown
  landing_page?: unknown
  referrer?: unknown
  first_touch?: unknown
  last_touch?: unknown
  fbp?: unknown
  fbc?: unknown
  qualification?: unknown
  /** The visitor's own request for the clinic's newsletter. See NewsletterConsent. */
  newsletter?: unknown
}

/**
 * A visitor asked for the clinic's newsletter on a form.
 *
 * Its own fact, with its own evidence. It is NOT `consent_marketing`, which is
 * the cookie choice that governs advertising identifiers, and neither implies
 * the other: someone may refuse marketing cookies and still ask for the
 * newsletter, or the reverse. What is kept is exactly what the person saw and
 * agreed to - the wording, its version and the form it was on.
 */
export interface NewsletterConsent {
  wording: string
  wording_version: string
  form: string
  url: string | null
}

/** Null unless the form says "consent: true" and says what the person was shown. Never inferred. */
export function newsletterConsent(raw: unknown): NewsletterConsent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const body = raw as Record<string, unknown>
  if (body.consent !== true) return null
  const wording = str(body.wording, 600)
  const version = str(body.wording_version, 80)
  const form = str(body.form, 120)
  // A tick without the words it was a tick against is not evidence of anything.
  if (!wording || wording.length < 20 || !version || !form) return null
  return { wording, wording_version: version, form, url: str(body.url, 500) }
}

export interface ValidLead {
  name: string
  phone_e164: string
  email: string | null
  consent_privacy: true
  consent_marketing: boolean
  event_id: string | null
  landing_page: string | null
  referrer: string | null
  first_touch: Touch
  last_touch: Touch
  fbp: string | null
  fbc: string | null
  qualification: Record<string, string> | null
  newsletter: NewsletterConsent | null
}

const ADVERTISING_IDENTIFIER_KEYS = new Set([
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'msclkid',
  'fbp',
  'fbc',
])

/** Trim, cap length, and treat empty strings as absent. */
function str(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().slice(0, max)
  return trimmed.length > 0 ? trimmed : null
}

function touch(value: unknown, includeAdvertisingIdentifiers: boolean): Touch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Touch = {}
  // Only keep string values, capped, so a hostile page cannot push a megabyte
  // of nested JSON into the row.
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const cleanKey = key.slice(0, 64)
    if (!includeAdvertisingIdentifiers && ADVERTISING_IDENTIFIER_KEYS.has(cleanKey)) continue
    if (typeof raw === 'string' && raw.length > 0) out[cleanKey] = raw.slice(0, 300)
  }
  return out
}

/** Enough for a long questionnaire, few enough that the row stays a lead row. */
const QUALIFICATION_MAX_KEYS = 24

/**
 * Landing-page quiz answers: a flat map of question id -> chosen value.
 *
 * Sanitised like `touch` and for the same reason - a page we do not control
 * must not be able to push nested JSON or a megabyte of prose into the row.
 * Keys are reduced to identifier characters so they stay safe to render and to
 * query by.
 *
 * Values stay opaque strings deliberately. The platform does not model any one
 * client's questionnaire; it stores what that client's page asked and lets the
 * page own the meaning. Nothing here is read by lib/delivery - these answers
 * never reach an ad platform.
 */
function qualification(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(out).length >= QUALIFICATION_MAX_KEYS) break
    if (typeof raw !== 'string' || raw.length === 0) continue
    const cleanKey = key.slice(0, 64).replace(/[^A-Za-z0-9_]/g, '')
    if (!cleanKey) continue
    out[cleanKey] = raw.slice(0, 300)
  }
  return Object.keys(out).length > 0 ? out : null
}

export type ValidationFailure = { ok: false; error: 'invalid_input'; field: string }
export type ValidationSuccess = { ok: true; lead: ValidLead }

export function validateLeadPayload(
  body: LeadPayload,
  defaultPhoneCountry = 'BG',
): ValidationSuccess | ValidationFailure {
  if (!body || typeof body !== 'object') return { ok: false, error: 'invalid_input', field: 'body' }
  const name = str(body.name, 120)
  if (!name || name.length < 2) return { ok: false, error: 'invalid_input', field: 'name' }

  const phoneRaw = typeof body.phone === 'string' ? body.phone : ''
  const parsed = parsePhoneNumberFromString(phoneRaw.startsWith('00') ? '+' + phoneRaw.slice(2) : phoneRaw, defaultPhoneCountry as CountryCode)
  const phone_e164 = parsed?.isValid() ? parsed.number : null
  if (!phone_e164) return { ok: false, error: 'invalid_input', field: 'phone' }

  const email = str(body.email, 254)
  if (email && !EMAIL_RE.test(email)) {
    return { ok: false, error: 'invalid_input', field: 'email' }
  }

  // Consent is not a formality: without it we have no lawful basis to store a
  // patient's contact details, so the lead is rejected rather than saved.
  if (body.consent_privacy !== true) {
    return { ok: false, error: 'invalid_input', field: 'consent_privacy' }
  }

  const consent_marketing = body.consent_marketing === true
  const last_touch = touch(body.last_touch, consent_marketing)
  const first_touch = touch(body.first_touch, consent_marketing)

  return {
    ok: true,
    lead: {
      name,
      phone_e164,
      email,
      consent_privacy: true,
      consent_marketing,
      event_id: str(body.event_id, 100),
      landing_page: str(body.landing_page, 500) ?? str(last_touch.landing_page, 500),
      referrer: str(body.referrer, 500) ?? str(last_touch.referrer, 500),
      first_touch,
      last_touch,
      fbp: consent_marketing ? str(body.fbp, 100) : null,
      fbc: consent_marketing ? str(body.fbc, 300) : null,
      // Not gated on marketing consent: these are the clinic's own intake
      // answers, given directly to the clinic, and they are never sent onward
      // to an ad platform. Marketing consent governs advertising identifiers,
      // which is a different question from whether the clinic may keep what a
      // patient told it about their own enquiry.
      qualification: qualification(body.qualification),
      // Independent of consent_marketing in both directions, and useless without an address.
      newsletter: email ? newsletterConsent(body.newsletter) : null,
    },
  }
}
