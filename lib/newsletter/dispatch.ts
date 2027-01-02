/**
 * Who receives an issue, the moment it is sent, and what happened afterwards.
 *
 * Three views of the same question, kept apart on purpose:
 *
 * - `project` answers "who would receive this if it went now". An estimate,
 *   computed live, shown to the clinic before it approves or schedules.
 * - `dispatchIssue` asks it again, for real, immediately before sending, and
 *   writes the answer down for every subscriber (newsletter_recipient_decisions).
 *   That record is not rewritten afterwards.
 * - `recordProviderEvent` writes what the mail provider later says became of
 *   each message. "Accepted" by the provider is never shown as "delivered".
 *
 * The worker runs as the service role, so every query here carries the
 * organisation it is about.
 */
import { AUTO_APPROVE_WINDOW_MS, BLOCKER_LABELS, checkState, decide, nextFreeSlot, sendBlockers, type Blocker, type DeliveryRow, type IssueRow, type NewsletterSettings, type Reason, type SubscriberState } from './domain'
import { publicBaseUrl, type NewsletterProvider } from './provider'
import { renderHash, renderIssue, type Dressing } from './render'
import { SYSTEM, audit, getOrg, getSettings, globalPaused, insertOnce, listSubscribers, must, stopSubscriber, type Actor, type Db, type OrgInfo } from './service'

export { BLOCKER_LABELS }

const MAX_ATTEMPTS = 3
/** An issue whose time passed this long ago is not sent late; a person reschedules it. */
const LATE_AFTER_MS = 6 * 3_600_000
/** How often, while sending, the stop switches are read again. */
const STOP_CHECK_EVERY = 20

export interface Projection {
  subscriber: SubscriberState
  eligible: boolean
  reason: Reason
}

/**
 * The instant an issue would go out: its own time, or the clinic's next weekly
 * slot that is not already held by another scheduled issue (`taken`).
 */
export function plannedSendAt(issue: Pick<IssueRow, 'send_at'>, settings: NewsletterSettings | null, org: Pick<OrgInfo, 'timezone'>, nowIso: string, taken: (string | null)[] = []): string {
  return issue.send_at ?? nextFreeSlot(nowIso, settings?.weekday ?? 2, settings?.send_minutes ?? 600, org.timezone, taken)
}

/** The times other scheduled issues of the clinic hold. */
export const takenSlots = (issues: Pick<IssueRow, 'id' | 'status' | 'send_at'>[], exceptId?: string): string[] =>
  issues.filter((i) => i.id !== exceptId && i.status === 'scheduled' && i.send_at).map((i) => i.send_at!)

/**
 * Who would receive this issue if it went at its planned time. An estimate:
 * the same rule is applied again, and its answer recorded, at the moment of
 * sending.
 */
export async function project(db: Db, orgId: string, issue: IssueRow, sendAt: string): Promise<Projection[]> {
  const subscribers = await listSubscribers(db, orgId)
  const sent = new Set(
    ((await must<{ email_hash: string }[]>(db.from('newsletter_deliveries').select('*').eq('organization_id', orgId).eq('issue_id', issue.id), 'delivery read')) ?? []).map((d) => d.email_hash),
  )
  return subscribers.map((subscriber) => ({ subscriber, ...decide(subscriber, { locale: issue.locale, send_at: sendAt }, sent.has(subscriber.email_hash)) }))
}

export const tally = (rows: { eligible: boolean; reason: Reason }[]): { eligible: number; excluded: number; byReason: [Reason, number][] } => {
  const byReason = new Map<Reason, number>()
  for (const row of rows) if (!row.eligible) byReason.set(row.reason, (byReason.get(row.reason) ?? 0) + 1)
  const eligible = rows.filter((row) => row.eligible).length
  return { eligible, excluded: rows.length - eligible, byReason: [...byReason.entries()].sort((a, b) => b[1] - a[1]) }
}

export function dressingFor(org: OrgInfo, settings: NewsletterSettings | null, issue: Pick<IssueRow, 'locale'>): Dressing {
  return { clinicName: org.name, address: settings?.brand.address, color: settings?.brand.color, footer: settings?.brand.footer, locale: issue.locale }
}

export function valuesFor(org: OrgInfo, settings: NewsletterSettings | null, subscriber: { first_name: string | null; unsubscribe_url: string | null }): Record<string, string | null> {
  return {
    'patient.first_name': subscriber.first_name,
    'clinic.name': org.name,
    'clinic.phone': settings?.brand.phone ?? null,
    'clinic.website_url': settings?.brand.website ?? null,
    'unsubscribe.url': subscriber.unsubscribe_url,
  }
}

export interface DispatchContext {
  now: string
  provider: NewsletterProvider | null
  envOn: boolean
  /** Where unsubscribe links point. Null means no link can be built, and nothing is sent. */
  baseUrl: string | null
}

export interface DispatchResult {
  issue_id: string
  /** True when nobody had checked the issue and this run approved it at its send time. */
  auto_approved?: boolean
  outcome: 'sent' | 'held' | 'stopped' | 'missed' | 'not_due' | 'retrying'
  blockers: Blocker[]
  accepted: number
  failed: number
  excluded: number
}

type Held = Blocker | 'no_public_url'

/**
 * Send one due issue. Safe to call twice, at once or after a crash: the issue
 * is claimed in one statement, and one person can have only one delivery row
 * for one issue.
 *
 * An issue nobody approved or disapproved is approved automatically here -
 * inside the claim, so it happens at most once - but only AT its send time.
 * Silence approves the scheduled moment, not a later one: if an unchecked
 * issue cannot go when it is due (any gate closed, or the worker saw it more
 * than AUTO_APPROVE_WINDOW_MS late), it is paused and waits for a person. It
 * is not left to go out by itself when the gate lifts. An issue a person
 * approved keeps the longer grace of LATE_AFTER_MS.
 */
export async function dispatchIssue(db: Db, issue: IssueRow, c: DispatchContext): Promise<DispatchResult> {
  const orgId = issue.organization_id
  const result: DispatchResult = { issue_id: issue.id, outcome: 'not_due', blockers: [], accepted: 0, failed: 0, excluded: 0 }
  const continuing = issue.status === 'sending'
  if (!continuing && (issue.status !== 'scheduled' || !issue.send_at || Date.parse(issue.send_at) > Date.parse(c.now))) return result

  const [org, settings, paused] = [await getOrg(db, orgId), await getSettings(db, orgId), await globalPaused(db)]
  const blockers: Held[] = sendBlockers({ issue, settings, globalPaused: paused, envOn: c.envOn, providerReady: !!c.provider })
  if (!c.baseUrl) blockers.push('no_public_url')

  const unchecked = !continuing && checkState(issue) === 'unchecked'
  const lateBy = Date.parse(c.now) - Date.parse(issue.send_at ?? c.now)
  const blocked = blockers.length > 0 || !c.provider || !settings?.sender_from
  const miss = async (reason: 'gate_closed' | 'late') => {
    // Only if it is still scheduled. The row in hand may be old: another worker may
    // have sent it, or a person may have paused or disapproved it, a moment ago.
    const moved = await must<unknown[]>(
      db.from('newsletter_issues').update({ status: 'paused' }).eq('organization_id', orgId).eq('id', issue.id).eq('status', 'scheduled').select(),
      'issue update',
    )
    if (!moved?.length) return result
    await audit(db, orgId, SYSTEM, 'issue.missed', 'issue', issue.id, { blockers, unchecked, reason })
    result.outcome = 'missed'
    return result
  }

  if (blocked) {
    result.blockers = blockers.filter((b): b is Blocker => b !== 'no_public_url')
    // Unchecked and it cannot go now: it does not wait for the gate. A person decides.
    if (unchecked) return miss('gate_closed')
    // Approved by a person: not sent late either, but it may wait a few hours for the gate.
    if (!continuing && lateBy > LATE_AFTER_MS) return miss('late')
    result.outcome = 'held'
    return result
  }
  if (!c.provider || !settings?.sender_from) return result
  // Nothing is in the way, but the scheduled moment is long gone and nobody ever looked at it.
  if (unchecked && lateBy > AUTO_APPROVE_WINDOW_MS) return miss('late')

  if (!continuing) {
    const { data, error } = await db.rpc('claim_newsletter_issue', { p_issue: issue.id, p_now: c.now, p_auto_window_seconds: Math.round(AUTO_APPROVE_WINDOW_MS / 1000) })
    if (error) throw new Error(`newsletter: claim failed (${error.code ?? 'unknown'})`)
    // Someone else has it, or it was paused, disapproved or edited in the meantime.
    const claimed = (data as IssueRow[] | null)?.[0]
    if (!claimed) return result
    // From here on: the row as claimed - the version that was approved, by a person or just now.
    result.auto_approved = claimed.approval_kind === 'auto' && unchecked
    issue = { ...issue, ...claimed, send_at: issue.send_at }
    await audit(db, orgId, SYSTEM, 'issue.sending', 'issue', issue.id, { version: issue.version, approval: issue.approval_kind })
  }

  // The authoritative answer, for every subscriber the clinic has, written once.
  const subscribers = await listSubscribers(db, orgId)
  const existing = new Map(
    ((await must<DeliveryRow[]>(db.from('newsletter_deliveries').select('*').eq('organization_id', orgId).eq('issue_id', issue.id), 'delivery read')) ?? []).map((d) => [d.email_hash, d]),
  )
  const tokens = new Map(
    ((await must<{ id: string; unsubscribe_token: string }[]>(db.from('newsletter_subscribers').select('*').eq('organization_id', orgId), 'subscriber read')) ?? []).map((s) => [s.id, s.unsubscribe_token]),
  )
  // A run that is being continued writes only to people the first run decided on:
  // someone who joined the list after the send moment waits for the next issue.
  const decided = continuing
    ? new Set(((await must<{ email_hash: string }[]>(db.from('newsletter_recipient_decisions').select('*').eq('organization_id', orgId).eq('issue_id', issue.id), 'decision read')) ?? []).map((d) => d.email_hash))
    : null
  const dressing = dressingFor(org, settings, issue)
  let handled = 0

  for (const subscriber of subscribers) {
    const had = existing.get(subscriber.email_hash)
    if (decided && !decided.has(subscriber.email_hash)) continue
    const decision = had ? { eligible: true, reason: 'eligible' as Reason } : decide(subscriber, { locale: issue.locale, send_at: issue.send_at! }, false)
    if (!had) {
      await insertOnce(
        db,
        'newsletter_recipient_decisions',
        { organization_id: orgId, issue_id: issue.id, subscriber_id: subscriber.id, email_hash: subscriber.email_hash, eligible: decision.eligible, reason: decision.reason, evaluated_at: c.now },
        'decision write',
      )
    }
    if (!decision.eligible) {
      result.excluded++
      continue
    }
    if (had && had.status !== 'queued') {
      if (had.accepted_at) result.accepted++
      continue
    }

    // The stop switches are read again as the run goes: a pause takes effect
    // within a few messages, not at the end.
    if (handled > 0 && handled % STOP_CHECK_EVERY === 0) {
      const now = await getSettings(db, orgId)
      if ((await globalPaused(db)) || now?.paused || !now?.sending_enabled) {
        await must(db.from('newsletter_issues').update({ status: 'paused' }).eq('organization_id', orgId).eq('id', issue.id), 'issue update')
        await audit(db, orgId, SYSTEM, 'issue.stopped', 'issue', issue.id, { accepted: result.accepted })
        result.outcome = 'stopped'
        return result
      }
    }
    handled++

    const token = tokens.get(subscriber.id)
    const unsubscribeUrl = token ? `${c.baseUrl}/n/${token}` : null
    const rendered = renderIssue(issue, valuesFor(org, settings, { first_name: subscriber.first_name, unsubscribe_url: unsubscribeUrl }), dressing)
    if (rendered.missing.length || !unsubscribeUrl) {
      // Should not happen once the blockers passed; if it does, this person is not written to.
      result.excluded++
      continue
    }
    const idemKey = `nl:${issue.id}:${subscriber.email_hash}`
    if (!had) {
      const written = await insertOnce(
        db,
        'newsletter_deliveries',
        {
          organization_id: orgId,
          issue_id: issue.id,
          subscriber_id: subscriber.id,
          email_hash: subscriber.email_hash,
          to_address: subscriber.email_normalized,
          issue_version: issue.version,
          from_address: settings.sender_from,
          subject: rendered.subject,
          body_html: rendered.html,
          body_text: rendered.text,
          idem_key: idemKey,
          queued_at: c.now,
        },
        'delivery write',
      )
      // Another worker wrote it first and is sending it.
      if (!written) continue
    }
    const attempts = (had?.attempts ?? 0) + 1
    try {
      const sent = await c.provider.send(
        { to: subscriber.email_normalized, from: settings.sender_from, reply_to: settings.sender_reply_to, subject: rendered.subject, html: rendered.html, text: rendered.text, unsubscribe_url: unsubscribeUrl, one_click_url: `${c.baseUrl}/api/v1/newsletter/unsubscribe/${token}` },
        idemKey,
      )
      await must(
        db.from('newsletter_deliveries').update({ status: 'accepted', accepted_at: c.now, provider: c.provider.id, provider_id: sent.provider_id, attempts, failure: null }).eq('organization_id', orgId).eq('idem_key', idemKey),
        'delivery update',
      )
      result.accepted++
    } catch {
      // The reason is a code. A provider's error text can echo the address.
      const gaveUp = attempts >= MAX_ATTEMPTS
      await must(
        db.from('newsletter_deliveries').update({ attempts, failure: 'provider_error', ...(gaveUp ? { status: 'failed' } : {}) }).eq('organization_id', orgId).eq('idem_key', idemKey),
        'delivery update',
      )
      if (gaveUp) result.failed++
    }
  }

  const after = (await must<DeliveryRow[]>(db.from('newsletter_deliveries').select('*').eq('organization_id', orgId).eq('issue_id', issue.id), 'delivery read')) ?? []
  if (after.some((d) => d.status === 'queued')) {
    // Some were not accepted yet. The issue stays "sending" and the next run tries them again.
    result.outcome = 'retrying'
    return result
  }
  const accepted = after.filter((d) => d.accepted_at).length
  await must(
    db.from('newsletter_issues').update({
      status: after.length > 0 && accepted === 0 ? 'failed' : 'sent',
      sent_at: c.now,
      sent_snapshot: {
        version: issue.version,
        approval_kind: issue.approval_kind,
        from: settings.sender_from,
        reply_to: settings.sender_reply_to,
        subject: issue.subject,
        content_hash: renderHash({ subject: issue.subject, text: `${issue.intro}\n${issue.body}\n${issue.signoff}` }),
        intended: after.length,
        accepted,
        failed: after.filter((d) => d.status === 'failed').length,
        excluded: result.excluded,
      },
    }).eq('organization_id', orgId).eq('id', issue.id),
    'issue update',
  )
  await audit(db, orgId, SYSTEM, 'issue.sent', 'issue', issue.id, { intended: after.length, accepted, excluded: result.excluded })
  result.outcome = 'sent'
  return result
}

/** Everything that is due, across clinics. Called by the worker route. */
export async function dispatchDue(db: Db, c: DispatchContext, limit: number = 5): Promise<DispatchResult[]> {
  const due = (await must<IssueRow[]>(db.from('newsletter_issues').select('*').eq('status', 'scheduled').lte('send_at', c.now).order('send_at', { ascending: true }).limit(limit), 'issue read')) ?? []
  const unfinished = (await must<IssueRow[]>(db.from('newsletter_issues').select('*').eq('status', 'sending').limit(limit), 'issue read')) ?? []
  const out: DispatchResult[] = []
  for (const issue of [...unfinished, ...due].slice(0, limit)) out.push(await dispatchIssue(db, issue, c))
  return out
}

// ------------------------------------------------------------------ what the provider reports
export type ProviderEventType = 'delivered' | 'bounced' | 'soft_bounced' | 'complained' | 'clicked' | 'opened' | 'unsubscribed' | 'failed'

export interface ProviderEvent {
  /** The provider's own id for this callback: the same callback twice is one event. */
  event_id: string
  provider_id: string
  type: ProviderEventType
  occurred_at: string
}

/**
 * Record one callback. Returns 'duplicate' for one already recorded and
 * 'unknown' for a message that is not ours; neither changes anything.
 *
 * A hard bounce or a complaint stops mail to that address for this clinic
 * only. An unsubscribe likewise: no other clinic's list is read or touched.
 */
export async function recordProviderEvent(db: Db, event: ProviderEvent): Promise<'recorded' | 'duplicate' | 'unknown'> {
  const delivery = await must<DeliveryRow>(db.from('newsletter_deliveries').select('*').eq('provider_id', event.provider_id).maybeSingle(), 'delivery read')
  if (!delivery) return 'unknown'
  const orgId = delivery.organization_id
  const fresh = await insertOnce(
    db,
    'newsletter_provider_events',
    { organization_id: orgId, delivery_id: delivery.id, event_id: event.event_id, type: event.type, occurred_at: event.occurred_at, payload_redacted: { type: event.type } },
    'provider event write',
  )
  if (!fresh) return 'duplicate'

  const actor: Actor = { userId: null, source: 'provider' }
  const set = async (patch: Record<string, unknown>) => {
    await must(db.from('newsletter_deliveries').update(patch).eq('organization_id', orgId).eq('id', delivery.id), 'delivery update')
  }
  const suppress = async (reason: 'hard_bounce' | 'complaint') => {
    await insertOnce(db, 'newsletter_suppressions', { organization_id: orgId, subscriber_id: delivery.subscriber_id, email_hash: delivery.email_hash, reason, source: 'provider' }, 'suppression write')
    await audit(db, orgId, actor, 'subscriber.stopped', 'subscriber', delivery.subscriber_id, { reason, source: 'provider' })
  }
  // A later, stronger fact is never overwritten by an earlier, weaker one arriving late.
  const final = delivery.status === 'bounced' || delivery.status === 'complained'
  switch (event.type) {
    case 'delivered':
      await set({ delivered_at: delivery.delivered_at ?? event.occurred_at, ...(final ? {} : { status: 'delivered' }) })
      break
    case 'bounced':
      await set({ bounced_at: delivery.bounced_at ?? event.occurred_at, ...(delivery.status === 'complained' ? {} : { status: 'bounced' }) })
      await suppress('hard_bounce')
      break
    case 'complained':
      await set({ complained_at: delivery.complained_at ?? event.occurred_at, status: 'complained' })
      await suppress('complaint')
      break
    case 'failed':
      if (!delivery.delivered_at && !final) await set({ status: 'failed', failure: 'provider_failed' })
      break
    case 'clicked':
      if (!delivery.first_click_at) await set({ first_click_at: event.occurred_at })
      break
    case 'opened':
      if (!delivery.first_open_at) await set({ first_open_at: event.occurred_at })
      break
    case 'unsubscribed':
      if (delivery.subscriber_id) await stopSubscriber(db, orgId, delivery.subscriber_id, 'unsubscribed', actor, 'provider')
      if (!delivery.unsubscribed_at) await set({ unsubscribed_at: event.occurred_at })
      break
    case 'soft_bounced':
      // The provider retries a temporary failure itself; it says nothing about the address.
      break
  }
  return 'recorded'
}

// ------------------------------------------------------------------ the subscriber's own page
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface TokenSubscriber {
  id: string
  organization_id: string
  email_hash: string
  frequency: 'weekly' | 'fortnightly' | 'paused'
}

/**
 * The one subscription an unsubscribe link opens: one person, one clinic. The
 * token is random, lives only in that person's own e-mail, and is all a
 * visitor holds.
 */
export async function subscriberForToken(db: Db, token: string): Promise<TokenSubscriber | null> {
  if (!TOKEN.test(token)) return null
  const { data } = await db.from('newsletter_subscribers').select('*').eq('unsubscribe_token', token).maybeSingle()
  return (data as TokenSubscriber | null) ?? null
}

/**
 * Leave this clinic's newsletter. Touches this clinic's row and nothing else:
 * the same address on another clinic's list is a different row with a
 * different token, and stays exactly as it was.
 */
export async function unsubscribeByToken(db: Db, token: string, nowIso: string): Promise<boolean> {
  const subscriber = await subscriberForToken(db, token)
  if (!subscriber) return false
  const fresh = await stopSubscriber(db, subscriber.organization_id, subscriber.id, 'unsubscribed', { userId: null, source: 'subscriber' }, 'unsubscribe_link')
  if (fresh) {
    // Credit the most recent issue they were sent, so "unsubscribes per issue" means something.
    const last = ((await must<DeliveryRow[]>(
      db.from('newsletter_deliveries').select('*').eq('organization_id', subscriber.organization_id).eq('email_hash', subscriber.email_hash).order('queued_at', { ascending: false }).limit(1),
      'delivery read',
    )) ?? [])[0]
    if (last && !last.unsubscribed_at) {
      await must(db.from('newsletter_deliveries').update({ unsubscribed_at: nowIso }).eq('organization_id', subscriber.organization_id).eq('id', last.id), 'delivery update')
    }
  }
  return true
}

export async function setFrequencyByToken(db: Db, token: string, frequency: 'weekly' | 'fortnightly' | 'paused'): Promise<boolean> {
  const subscriber = await subscriberForToken(db, token)
  if (!subscriber) return false
  await must(db.from('newsletter_subscribers').update({ frequency }).eq('organization_id', subscriber.organization_id).eq('id', subscriber.id), 'subscriber update')
  await audit(db, subscriber.organization_id, { userId: null, source: 'subscriber' }, 'subscriber.frequency', 'subscriber', subscriber.id, { frequency })
  return true
}

/** Resend's event names, mapped to ours. Null for anything we do not act on. */
export function resendEvent(payload: unknown, eventId: string | null): ProviderEvent | null {
  const body = (payload && typeof payload === 'object' ? payload : {}) as { type?: unknown; created_at?: unknown; data?: { email_id?: unknown; bounce?: { type?: unknown } } }
  const providerId = body.data?.email_id
  if (!eventId || typeof providerId !== 'string' || !providerId) return null
  const occurred = typeof body.created_at === 'string' && Number.isFinite(Date.parse(body.created_at)) ? new Date(body.created_at).toISOString() : new Date().toISOString()
  const map: Record<string, ProviderEventType> = {
    'email.delivered': 'delivered',
    'email.complained': 'complained',
    'email.clicked': 'clicked',
    'email.opened': 'opened',
    'email.failed': 'failed',
  }
  let type: ProviderEventType | undefined = typeof body.type === 'string' ? map[body.type] : undefined
  // Only a permanent bounce says something about the address.
  if (body.type === 'email.bounced') type = body.data?.bounce?.type === 'Temporary' ? 'soft_bounced' : 'bounced'
  return type ? { event_id: eventId, provider_id: providerId, type, occurred_at: occurred } : null
}
