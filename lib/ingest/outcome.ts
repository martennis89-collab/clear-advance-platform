/**
 * What another system is allowed to tell us happened to a lead.
 *
 * A clinic's own software knows things the console never sees: that a patient
 * turned up, that they paid. Those are the facts the whole platform exists to
 * report, so they need a door of their own -- and it has to be a narrow one.
 *
 * Two rules shape it.
 *
 * It writes domain rows only: an appointment, a sale. Tracking events stay
 * trigger-derived, so an external system can state a fact but can never author
 * the conversion we report to an ad platform as truth.
 *
 * And every write carries the caller's own operation id. A person typing into
 * the console cannot easily submit the same sale twice; a CRM retrying a
 * webhook does it routinely, and without that id a retry becomes a second sale,
 * a second event, and a second Purchase in Meta.
 */

export type OutcomeKind = 'appointment_booked' | 'appointment_attended' | 'sale'

const KINDS: OutcomeKind[] = ['appointment_booked', 'appointment_attended', 'sale']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface OutcomePayload {
  source_system: string
  source_event_id: string
  outcome: OutcomeKind
  occurred_at: string
  lead_reference?: string
  source_lead_id?: string
  amount_minor?: number
  currency?: string
  note?: string
}

export type OutcomeResult =
  | { ok: true; value: OutcomePayload }
  | { ok: false; error: string; field: string }

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
    ? value.trim()
    : null
}

export function validateOutcome(body: unknown): OutcomeResult {
  const fail = (error: string, field: string): OutcomeResult => ({ ok: false, error, field })
  if (!body || typeof body !== 'object') return fail('invalid_input', 'body')
  const raw = body as Record<string, unknown>

  const source_system = text(raw.source_system, 32)
  if (!source_system || !/^[a-z0-9_-]{1,32}$/.test(source_system)) {
    return fail('invalid_source_system', 'source_system')
  }

  // The idempotency key. Required, never generated for the caller: inventing one
  // would defeat the whole point, because a retry would invent a different one.
  const source_event_id = text(raw.source_event_id, 200)
  if (!source_event_id) return fail('source_event_id_required', 'source_event_id')

  const outcome = raw.outcome
  if (typeof outcome !== 'string' || !KINDS.includes(outcome as OutcomeKind)) {
    return fail('invalid_outcome', 'outcome')
  }

  // Identify the lead by ours or by theirs. Never by phone or email: two family
  // members share a phone, and silently merging them would attribute one
  // person's treatment to another.
  const lead_reference = text(raw.lead_reference, 64)
  const source_lead_id = text(raw.source_lead_id, 200)
  if (!lead_reference && !source_lead_id) return fail('lead_required', 'lead_reference')
  if (lead_reference && !UUID.test(lead_reference)) return fail('invalid_lead_reference', 'lead_reference')

  const occurredRaw = text(raw.occurred_at, 40)
  if (!occurredRaw) return fail('occurred_at_required', 'occurred_at')
  const occurred = new Date(occurredRaw)
  if (Number.isNaN(occurred.getTime())) return fail('invalid_occurred_at', 'occurred_at')
  // Refused at the door rather than at Meta, which answers a future timestamp
  // with an opaque code 100 hours later and no field name.
  if (occurred.getTime() > Date.now() + 60_000) return fail('occurred_at_in_future', 'occurred_at')

  const value: OutcomePayload = {
    source_system,
    source_event_id,
    outcome: outcome as OutcomeKind,
    occurred_at: occurred.toISOString(),
    ...(lead_reference ? { lead_reference } : {}),
    ...(source_lead_id ? { source_lead_id } : {}),
    ...(text(raw.note, 500) ? { note: text(raw.note, 500)! } : {}),
  }

  if (outcome === 'sale') {
    const amount = raw.amount_minor
    if (!Number.isSafeInteger(amount) || (amount as number) <= 0 || (amount as number) > 1e12) {
      // Minor units only. A float here is how 1899.99 becomes 1899.9899999 and
      // a clinic's revenue stops reconciling.
      return fail('invalid_amount_minor', 'amount_minor')
    }
    const currency = text(raw.currency, 3)?.toUpperCase()
    if (!currency || !/^[A-Z]{3}$/.test(currency)) return fail('invalid_currency', 'currency')
    value.amount_minor = amount as number
    value.currency = currency
  } else if (raw.amount_minor !== undefined) {
    // Money on a non-sale is a category error, and silently dropping it would
    // hide a caller's mistake until someone asked why revenue was missing.
    return fail('amount_not_allowed', 'amount_minor')
  }

  return { ok: true, value }
}
