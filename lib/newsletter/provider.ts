/**
 * The way a newsletter leaves the building: one shared Resend account, with
 * this application - not Resend - as every clinic's list.
 *
 * Why it is built this way (decided by Martin on 22 November 2026, after the
 * findings recorded in NEWSLETTER.md section 3):
 *
 * - Resend Broadcasts cannot keep two clinics apart inside one account. A
 *   contact's `unsubscribed` flag is global ("will be unsubscribed from all
 *   Broadcasts") and the unsubscribe page is one page "used for every domain on
 *   your team". So Broadcasts, contacts, segments and topics are NOT used.
 * - Each message is sent on its own through POST /emails, to one person, from
 *   the clinic's own verified sender, carrying that person's own unsubscribe
 *   address for that one clinic. Who is on which list, who left it and who
 *   bounced is decided in our tables (migration 0036) before anything is
 *   handed over, so nothing Resend holds can join two clinics together.
 * - Resend's pricing page says a newsletter may be sent this way provided the
 *   recipients consented, there is a visible unsubscribe link, and the
 *   List-Unsubscribe and List-Unsubscribe-Post headers are set. Its Acceptable
 *   Use Policy (read 22 November 2026) adds: recipients must have "explicitly
 *   opted in", an opt-out must be honoured "within 7 days", the bounce rate
 *   must stay under 4% and the complaint rate under 0.08% - and those two are
 *   counted for the whole account, so one clinic's bad list is every clinic's
 *   problem. See RESEND_LIMITS below and the warnings built on it.
 *
 * Nothing is sent unless NEWSLETTER_SENDING is exactly "true" and a key is
 * present - and then only what passed every other switch (domain.sendBlockers).
 * Both are unset everywhere. Setting them needs Martin's explicit approval.
 */

export interface NewsletterMessage {
  to: string
  from: string
  reply_to: string | null
  subject: string
  html: string
  text: string
  /** The person's own page for this one clinic: the visible link in the footer. */
  unsubscribe_url: string
  /** RFC 8058: where a mail program posts when the reader presses its own "unsubscribe". */
  one_click_url: string
}

export interface NewsletterProvider {
  id: string
  /** Hands one message to the provider. Throws when it was not accepted. Idempotent on the key. */
  send(message: NewsletterMessage, idempotencyKey: string): Promise<{ provider_id: string }>
}

/** What Resend's Acceptable Use Policy allows, for the whole account. */
export const RESEND_LIMITS = { bouncePct: 4, complaintPct: 0.08, optOutDays: 7 } as const

const RESEND_ENDPOINT = 'https://api.resend.com/emails'

/** The environment half of the stop switch. Exactly "true" and nothing else. */
export function newsletterSendingEnabledInEnv(): boolean {
  return process.env.NEWSLETTER_SENDING === 'true'
}

/** The request Resend receives for one message. Pure, so a test can read exactly what would be sent. */
export function resendRequest(message: NewsletterMessage): Record<string, unknown> {
  return {
    from: message.from,
    // One recipient per request, always: no address ever travels beside another.
    to: [message.to],
    ...(message.reply_to ? { reply_to: message.reply_to } : {}),
    subject: message.subject,
    html: message.html,
    text: message.text,
    headers: {
      'List-Unsubscribe': `<${message.one_click_url}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  }
}

/**
 * The real provider, or null. Null whenever the switch is off or there is no
 * key - and with no provider nothing can be sent, whatever the database says.
 *
 * `NEWSLETTER_RESEND_API_KEY` if set, so newsletters can use a key restricted
 * to sending; otherwise the account's `RESEND_API_KEY`.
 */
export function newsletterProvider(fetcher: typeof fetch = fetch): NewsletterProvider | null {
  const apiKey = process.env.NEWSLETTER_RESEND_API_KEY || process.env.RESEND_API_KEY
  if (!newsletterSendingEnabledInEnv() || !apiKey) return null
  return {
    id: 'resend',
    async send(message, idempotencyKey) {
      const res = await fetcher(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          // Resend keeps a key for 24 hours and answers a repeat with the
          // original result instead of sending again.
          'Idempotency-Key': idempotencyKey.slice(0, 256),
        },
        body: JSON.stringify(resendRequest(message)),
        signal: AbortSignal.timeout(8000),
      })
      // The status only. The response body can echo the recipient.
      if (!res.ok) throw new Error(`resend responded ${res.status}`)
      const body = (await res.json().catch(() => null)) as { id?: string } | null
      if (!body?.id) throw new Error('resend returned no id')
      return { provider_id: body.id }
    },
  }
}

/** The public https address unsubscribe links are built on, or null when there is none. */
export function publicBaseUrl(): string | null {
  const base = (process.env.APP_BASE_URL ?? '').replace(/\/+$/, '')
  return /^https:\/\/[^\s<>"']{4,300}$/.test(base) ? base : null
}
