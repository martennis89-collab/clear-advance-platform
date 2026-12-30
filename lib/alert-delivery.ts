/**
 * Did the "ready to book" alert reach the clinic?
 *
 * The alert is one email per lead (lib/booking-alert.ts). The mail provider tells
 * us what became of it in two ways, and both end in the same four columns on the
 * lead: a webhook the provider calls when something happens, and a question we
 * can ask about one message while its state is still open. Either is enough; the
 * webhook is the prompt one, the question covers the time before a webhook is set
 * up and any event that was missed.
 *
 * What the words mean, because the screen must not promise more than is known:
 *   sent       the provider accepted the message from us
 *   delayed    the recipient's mail server has not accepted it yet; still trying
 *   delivered  the recipient's mail server accepted it. Not "read", and not proof
 *              it avoided the spam folder
 *   opened     the message was displayed (only reported when open tracking is on
 *              for the sending domain; many mail apps hide it)
 *   bounced    the recipient's mail server refused it: the clinic did not get it
 *   complained the recipient marked it as spam
 *   failed     the provider could not send it
 *
 * Not a framework: one message, one current state. No history is kept.
 */

export const ALERT_STATES = ['sent', 'delayed', 'delivered', 'opened', 'bounced', 'complained', 'failed'] as const
export type AlertState = (typeof ALERT_STATES)[number]

/** The clinic has it, or we know it never will: nothing further is expected. */
export const isSettled = (s: AlertState | null) => s === 'delivered' || s === 'opened' || s === 'bounced' || s === 'complained' || s === 'failed'
/** The clinic does not have the email and will not get it without someone acting. */
export const isProblem = (s: AlertState | null) => s === 'bounced' || s === 'complained' || s === 'failed'

// How far along a state is. A later report never moves a message backwards: a
// "sent" that arrives after "delivered" (events are not ordered) changes nothing.
const RANK: Record<AlertState, number> = { sent: 0, delayed: 1, delivered: 2, opened: 3, bounced: 4, failed: 4, complained: 5 }

/** Whether a newly reported state should replace the stored one. */
export function supersedes(next: AlertState, current: AlertState | null): boolean {
  if (!current) return true
  if (next === current) return false
  // An open after a bounce cannot be the same delivery; a complaint always counts.
  if (isProblem(current) && next !== 'complained') return false
  return RANK[next] > RANK[current]
}

/** The provider's word for a state, from a webhook type or a message's last event, as ours. */
export function alertStateOf(providerWord: string | null | undefined, bounceType?: string | null): AlertState | null {
  const w = (providerWord ?? '').replace(/^email\./, '')
  switch (w) {
    case 'sent': case 'queued': case 'scheduled': return 'sent'
    case 'delivery_delayed': return 'delayed'
    case 'delivered': return 'delivered'
    case 'opened': case 'clicked': return 'opened'
    // A temporary bounce is retried by the provider: for us it is a delay.
    case 'bounced': return bounceType === 'Temporary' ? 'delayed' : 'bounced'
    case 'complained': return 'complained'
    case 'failed': case 'canceled': case 'suppressed': return 'failed'
    default: return null
  }
}

export interface AlertEvent { email_id: string; state: AlertState; at: string | null }
/** A provider webhook body as a state change of one message, or null when it is not one we use. */
export function alertEvent(payload: unknown): AlertEvent | null {
  const body = payload as { type?: unknown; created_at?: unknown; data?: { email_id?: unknown; created_at?: unknown; bounce?: { type?: unknown } } } | null
  if (!body || typeof body.type !== 'string') return null
  const id = body.data?.email_id
  if (typeof id !== 'string' || !id) return null
  const state = alertStateOf(body.type, typeof body.data?.bounce?.type === 'string' ? body.data.bounce.type : null)
  if (!state) return null
  const at = typeof body.created_at === 'string' && !Number.isNaN(Date.parse(body.created_at)) ? new Date(body.created_at).toISOString() : null
  return { email_id: id, state, at }
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails'
/**
 * Ask the provider what became of one message. Returns null when it cannot say:
 * the key is one that may only send (the provider refuses the question), the
 * network failed, or the answer is not one we understand. Null is never an error
 * to the caller: the stored state simply stays as it is.
 */
export async function fetchAlertState(emailId: string, apiKey: string | undefined, fetcher: typeof fetch = fetch): Promise<AlertState | null> {
  if (!apiKey || !/^[\w-]{8,80}$/.test(emailId)) return null
  try {
    const res = await fetcher(`${RESEND_ENDPOINT}/${emailId}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(6000) })
    if (!res.ok) return null
    const body = (await res.json()) as { last_event?: unknown }
    return alertStateOf(typeof body.last_event === 'string' ? body.last_event : null)
  } catch {
    return null
  }
}

/**
 * The storage a state change needs, narrowed so the rule can be tested without a
 * database. `find` is by the provider's message id only: the event names no
 * organisation and must not be trusted to.
 */
export interface AlertDeliveryStore {
  find(emailId: string): Promise<{ lead_id: string; organization_id: string; status: AlertState | null } | null>
  save(leadId: string, organizationId: string, state: AlertState, at: string): Promise<void>
}
/** Apply a reported state to the lead it belongs to. Returns whether anything changed. */
export async function applyAlertState(store: AlertDeliveryStore, event: AlertEvent, nowIso: string): Promise<boolean> {
  const row = await store.find(event.email_id)
  if (!row || !supersedes(event.state, row.status)) return false
  await store.save(row.lead_id, row.organization_id, event.state, event.at ?? nowIso)
  return true
}
