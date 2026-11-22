/**
 * The way a newsletter leaves the building - and, today, the reason none does.
 *
 * THERE IS NO REAL PROVIDER HERE, ON PURPOSE. Which one to use is an open
 * decision recorded in NEWSLETTER.md ("Provider decision"). What was verified
 * against Resend's documentation on 22 November 2026:
 *
 * - Resend Broadcasts cannot keep two clinics apart inside one Resend team. A
 *   contact's `unsubscribed` flag is global: "the contact will be unsubscribed
 *   from all Broadcasts", and "they will not receive emails from your account,
 *   even if they have opted in to a specific Topic". The unsubscribe page is
 *   one page "used for every domain on your team". So a person on two clinics'
 *   lists who leaves one would stop receiving both, on a page carrying one
 *   brand. That fails this module's first rule.
 * - Two arrangements would hold the rule: a separate Resend team per clinic
 *   (each "distinct, with its own API keys, billing, and usage"), or sending
 *   each message through the /emails API with this application as the list -
 *   which Resend's pricing page says is permitted for a newsletter provided
 *   recipients consented, there is a visible unsubscribe link and the
 *   List-Unsubscribe and List-Unsubscribe-Post headers are set. Both have
 *   costs and neither was chosen by a person yet.
 *
 * Until one is chosen, `newsletterProvider()` returns null and nothing can be
 * handed to anyone, whatever the switches say. The interface is here so the
 * rest of the module - and its tests, with a fake - is complete without it.
 */

export interface NewsletterMessage {
  to: string
  from: string
  reply_to: string | null
  subject: string
  html: string
  text: string
  /** RFC 8058 one-click unsubscribe, pointing at this clinic's own page for this one person. */
  unsubscribe_url: string
}

export interface NewsletterProvider {
  id: string
  /** Hands one message to the provider. Throws when it was not accepted. Idempotent on the key. */
  send(message: NewsletterMessage, idempotencyKey: string): Promise<{ provider_id: string }>
}

/** The environment half of the stop switch. Exactly "true" and nothing else. */
export function newsletterSendingEnabledInEnv(): boolean {
  return process.env.NEWSLETTER_SENDING === 'true'
}

/** The real provider, or null. Null until the provider decision is made: see the note above. */
export function newsletterProvider(): NewsletterProvider | null {
  return null
}

/** The public https address unsubscribe links are built on, or null when there is none. */
export function publicBaseUrl(): string | null {
  const base = (process.env.APP_BASE_URL ?? '').replace(/\/+$/, '')
  return /^https:\/\/[^\s<>"']{4,300}$/.test(base) ? base : null
}
