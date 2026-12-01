/**
 * Which conversion events a client has approved to leave the platform.
 *
 * Pure on purpose: the dispatcher calls it, the console form validates with it,
 * and tests pin it, with no database in the way. The rule lives in one place so a
 * new destination or a new event cannot quietly skip it.
 *
 * integrations.approved_events means:
 *   null        legacy, unreviewed: an integration older than migration 0039.
 *               Everything is still sent, and the console says so. Disabling it
 *               would be a production change nobody asked for.
 *   []          nothing is sent. The default for every new integration.
 *   [...]       only these.
 * undefined (the column was not selected) fails closed: a query that forgets the
 * column must never open the gate.
 *
 * 'sale' is Purchase and carries the amount; Meta rejects a Purchase without
 * value, so approving 'sale' is the explicit approval to send the amount.
 */
export const APPROVABLE_EVENTS = [
  'lead_created',
  'lead_qualified',
  'appointment_booked',
  'appointment_attended',
  'sale',
] as const

export type ApprovableEvent = (typeof APPROVABLE_EVENTS)[number]

export type EventPolicyDecision =
  | { send: true; basis: 'approved' | 'legacy_unreviewed' }
  | { send: false; basis: 'not_approved' }

export function eventPolicy(
  approved: readonly string[] | null | undefined,
  eventName: string,
): EventPolicyDecision {
  if (approved === null) return { send: true, basis: 'legacy_unreviewed' }
  if (Array.isArray(approved) && approved.includes(eventName)) return { send: true, basis: 'approved' }
  return { send: false, basis: 'not_approved' }
}

/** Validates what the console form submitted. Unknown names are an error, not ignored. */
export function parseApprovedEvents(raw: readonly string[]): ApprovableEvent[] {
  const chosen = new Set<string>()
  for (const name of raw) {
    if (!(APPROVABLE_EVENTS as readonly string[]).includes(name)) throw new Error('invalid_event')
    chosen.add(name)
  }
  return APPROVABLE_EVENTS.filter((name) => chosen.has(name))
}
