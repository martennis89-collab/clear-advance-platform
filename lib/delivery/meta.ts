/**
 * Translate our event into Meta's Conversions API shape.
 *
 * The hashing has already happened in `buildPayload`, which is the single place
 * that normalises personal data. This module only reshapes - if it hashed
 * anything itself there would be two normalisation rules to keep in agreement,
 * and they would eventually disagree.
 */
import type { DeliveryPayload } from './payload'
import { outboundPageUrl } from './url'

// Keep aligned with Meta's maintained server-side GTM template. Pinning the
// version makes a future API change deliberate instead of silently changing
// the conversion contract underneath us.
const META_API_VERSION = 'v25.0'

/**
 * Meta matches on its own vocabulary. Three of ours map onto standard events;
 * attendance has no standard equivalent, because Meta's catalogue was written
 * for e-commerce and a patient turning up to a clinic three weeks later is not
 * a thing it anticipated. A custom name is correct here, not a forced fit.
 */
const EVENT_NAMES: Record<string, string> = {
  lead_created: 'Lead',
  lead_qualified: 'QualifiedLead',
  appointment_booked: 'Schedule',
  appointment_attended: 'AppointmentAttended',
  sale: 'Purchase',
}

/** Fields Meta expects as arrays of hashes; everything else goes as a string. */
const HASHED_FIELDS = new Set(['em', 'ph', 'fn', 'ln', 'ct', 'st', 'zp', 'country', 'db', 'ge', 'external_id'])

export function metaEventName(internal: string): string {
  return EVENT_NAMES[internal] ?? internal
}

export function buildMetaBody(
  payload: DeliveryPayload,
  options: { accessToken: string; testEventCode?: string | null },
) {
  const userData: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(payload.user_data)) {
    userData[field] = HASHED_FIELDS.has(field) ? [value] : value
  }

  const event: Record<string, unknown> = {
    event_name: metaEventName(payload.event_name),
    event_time: payload.event_time,
    // Shared with the landing page's browser pixel, so Meta collapses the two
    // into one conversion instead of counting the lead twice.
    event_id: payload.event_id,
    action_source: payload.action_source,
    user_data: userData,
  }

  // Scheme, host and path only - never a query string or fragment (url.ts).
  // Applied here too, not just in buildPayload, because the commerce path
  // builds its payload separately.
  const sourceUrl = outboundPageUrl(payload.attribution.landing_page)
  if (payload.action_source === 'website' && sourceUrl) {
    event.event_source_url = sourceUrl
  }

  if (payload.value !== undefined) {
    event.custom_data = { value: payload.value, currency: payload.currency, ...(payload.order_id ? { order_id: payload.order_id } : {}) }
  }

  return {
    data: [event],
    // Meta accepts the token in the body as well as the query string. In the
    // body it cannot be captured by anything that records URLs: proxy logs,
    // error messages, crash reports.
    access_token: options.accessToken,
    ...(options.testEventCode ? { test_event_code: options.testEventCode } : {}),
  }
}

/**
 * Meta's endpoint, or a local stand-in so the delivery path can be proved
 * without posting test conversions into a real pixel.
 *
 * The override is ignored in production. A misplaced environment variable must
 * never be able to divert a client's conversions somewhere else.
 */
function graphBase(): string {
  if (process.env.NODE_ENV !== 'production' && process.env.META_GRAPH_BASE) {
    return process.env.META_GRAPH_BASE.replace(/\/$/, '')
  }
  return 'https://graph.facebook.com'
}

export function metaEndpoint(pixelId: string): string {
  return `${graphBase()}/${META_API_VERSION}/${pixelId}/events`
}

/**
 * Meta answers 200 with a receipt, and non-2xx with a message worth keeping.
 * "container responded 400" tells an operator nothing; Meta's own text names
 * the field it rejected.
 */
export function metaError(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body)
    const error = parsed?.error
    const message = error?.message
    const userTitle = error?.error_user_title
    const userMessage = error?.error_user_msg
    const detail = [userTitle, userMessage]
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .join(': ')
    const code = [error?.code, error?.error_subcode]
      .filter((value) => typeof value === 'number')
      .join('/')

    if (detail) {
      return `Meta rejected the event: ${detail}${code ? ` (code ${code})` : ''}`
    }
    if (typeof message === 'string') return `Meta rejected the event: ${message}`
  } catch {
    // fall through to the status
  }
  return `Meta responded ${status}`
}

/**
 * A 2xx response alone is not enough evidence that Meta accepted the event.
 * Its success receipt reports how many events were received; require a positive
 * integer so the queue cannot record a false success on an empty response.
 */
export function metaAcceptedEvents(body: string): number | null {
  try {
    const count = JSON.parse(body)?.events_received
    return Number.isInteger(count) && count > 0 ? count : null
  } catch {
    return null
  }
}
