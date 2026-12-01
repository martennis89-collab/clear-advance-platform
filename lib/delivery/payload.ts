import { createHash } from 'node:crypto'
import type { Lead, TrackingEvent, TrackingEventName } from '@/lib/types'

/**
 * The payload we hand to a client's Stape container.
 *
 * Personal data leaves here already hashed. Meta and Google both want SHA-256
 * of normalised values anyway, so hashing at our boundary costs nothing and
 * means a patient's phone number never exists in plain text inside a tagging
 * container, a container log, or anyone's screen recording of one.
 *
 * What is NOT hashed: `fbp`, `fbc` and the click ids. Those are opaque
 * advertising identifiers, not personal details, and the platforms match on
 * them literally.
 *
 * CONTRACT NOTE: the container's data client must be configured to accept this
 * shape at the configured endpoint. Confirm the path and field mapping against
 * the actual Stape container before pointing a live client at it - this is our
 * shape, not a Stape standard.
 */

/** Meta and Google both specify SHA-256 over a trimmed, lowercased value. */
function hash(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const normalised = value.trim().toLowerCase()
  if (!normalised) return undefined
  return createHash('sha256').update(normalised).digest('hex')
}

/** Phone must be digits only, no leading plus, before hashing. */
function hashPhone(e164: string | null | undefined): string | undefined {
  if (!e164) return undefined
  return hash(e164.replace(/\D/g, ''))
}

/**
 * Meta's action_source. `lead_created` happened in a browser; everything after
 * it happened in a clinic and was typed into a CRM, which is what
 * system_generated means.
 */
function actionSource(name: TrackingEventName): 'website' | 'system_generated' {
  return name === 'lead_created' ? 'website' : 'system_generated'
}

/**
 * The page a lead came from, reduced to scheme and host.
 *
 * `landing_page` is whatever the landing page posted: up to 500 characters of
 * caller-controlled text. A query string can carry quiz answers, an email
 * address or any parameter a page decides to add; a fragment or embedded
 * credentials can carry more; and a path can name a treatment, a condition or
 * a person. Meta's health and wellness restrictions treat anything after the
 * domain as potentially prohibited, and the URL also lands in logs and Events
 * Manager. Meta needs an event_source_url on a website event, not the page, so
 * we send the site and nothing after it.
 *
 * Anything that is not an http(s) URL is dropped rather than repaired.
 */
export function safeSourceUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text || text.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(text)) return null
  try {
    const url = new URL(text)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (!url.hostname) return null
    return `${url.protocol}//${url.host}/`
  } catch {
    return null
  }
}

/** Applies safeSourceUrl to the one attribution field that is a URL. */
export function sanitiseAttribution(attribution: Record<string, string>): Record<string, string> {
  const { landing_page, ...rest } = attribution
  const safe = safeSourceUrl(landing_page)
  return safe ? { ...rest, landing_page: safe } : rest
}

export interface DeliveryPayload {
  client: string
  event_name: TrackingEventName
  /** Deduplication key. For lead_created this is the landing page's own id. */
  event_id: string
  event_time: number
  event_time_iso: string
  action_source: 'website' | 'system_generated'
  test_mode: boolean
  value?: number
  currency?: string
  user_data: Record<string, string>
  attribution: Record<string, string>
  lead_reference: string
  order_id?: string
}

export function buildPayload(args: {
  event: Pick<
    TrackingEvent,
    'event_name' | 'event_id' | 'occurred_at' | 'value_minor' | 'currency' | 'lead_id'
  >
  lead: Pick<
    Lead,
    'name' | 'phone_e164' | 'email' | 'landing_page' | 'utm_source' | 'utm_campaign'
  > &
    Record<string, unknown>
  organizationSlug: string
  testMode: boolean
}): DeliveryPayload {
  const { event, lead } = args

  // Send the first and final name tokens separately: Meta accepts both as
  // normalized hashes. For a three-part Bulgarian name, the middle patronymic
  // is intentionally omitted and the final family name becomes `ln`.
  const nameParts = lead.name?.trim().split(/\s+/).filter(Boolean) ?? []
  const firstName = nameParts[0]
  const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : undefined

  const userData: Record<string, string> = {}
  const add = (key: string, value: string | undefined) => {
    if (value) userData[key] = value
  }

  add('em', hash(lead.email))
  add('ph', hashPhone(lead.phone_e164))
  add('fn', hash(firstName))
  add('ln', hash(lastName))
  // Opaque advertising identifiers - matched literally, never hashed.
  add('fbp', asString(lead.fbp))
  add('fbc', asString(lead.fbc))

  const attribution: Record<string, string> = {}
  for (const key of [
    'fbclid',
    'gclid',
    'gbraid',
    'wbraid',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_content',
    'utm_term',
  ]) {
    const value = asString(lead[key])
    if (value) attribution[key] = value
  }
  const landingPage = safeSourceUrl(lead.landing_page)
  if (landingPage) attribution.landing_page = landingPage

  const payload: DeliveryPayload = {
    client: args.organizationSlug,
    event_name: event.event_name,
    event_id: event.event_id,
    event_time: Math.floor(new Date(event.occurred_at).getTime() / 1000),
    event_time_iso: event.occurred_at,
    action_source: actionSource(event.event_name),
    test_mode: args.testMode,
    user_data: userData,
    attribution,
    lead_reference: event.lead_id,
  }

  // Only a sale carries money. Sent in major units because that is what both
  // Meta and Google expect on the wire; the integer minor unit stays ours.
  if (event.value_minor !== null && event.currency) {
    payload.value = event.value_minor / 100
    payload.currency = event.currency
  }

  return payload
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
