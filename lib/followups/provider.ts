/**
 * The way out of the building, behind one interface.
 *
 * Built on what lib/patient-email.ts already does: Resend over fetch, the
 * clinic's own From and Reply-To, and "unconfigured means send nothing". Two
 * things are added. An idempotency key travels with every request, so a retry
 * after a timeout cannot become a second e-mail. And a failure is thrown rather
 * than swallowed, because the outbox needs to know to try again.
 *
 * SMS and Viber would be further implementations of the same shape. They are
 * locked in CLAUDE.md and nothing here prepares for them.
 */

export interface OutMessage {
  to: string
  from: string
  reply_to: string | null
  subject: string
  html: string
  text: string
}

export interface EmailProvider {
  id: string
  /** Hands one message to the provider. Throws when it was not accepted. */
  send(message: OutMessage, idempotencyKey: string): Promise<{ provider_id: string }>
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails'

/**
 * The environment half of the kill switch. Exactly "true" and nothing else, as
 * with ASSISTANT_ENABLED: a typo, an empty value or "1" all mean off.
 */
export function sendingEnabledInEnv(): boolean {
  return process.env.FOLLOWUP_SENDING === 'true'
}

/**
 * The real provider, or null. Null whenever the switch is off or there is no
 * key - and with no provider nothing can be sent, whatever the database says.
 */
export function emailProvider(): EmailProvider | null {
  const apiKey = process.env.RESEND_API_KEY
  if (!sendingEnabledInEnv() || !apiKey) return null
  return {
    id: 'resend',
    async send(message, idempotencyKey) {
      const res = await fetch(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          // Resend keeps a key for 24 hours and answers a repeat with the
          // original result instead of sending again.
          'Idempotency-Key': idempotencyKey.slice(0, 256),
        },
        body: JSON.stringify({
          from: message.from,
          to: [message.to],
          ...(message.reply_to ? { reply_to: message.reply_to } : {}),
          subject: message.subject,
          html: message.html,
          text: message.text,
        }),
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
