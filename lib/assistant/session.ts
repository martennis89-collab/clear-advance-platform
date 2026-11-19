import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Session tokens.
 *
 * A public page cannot hold a secret, so the assistant's public id proves
 * nothing. What a browser holds instead is this: a short-lived token the
 * server signed when it opened the session, naming one session row. Every
 * later request is tied to that row - and through it to one assistant and one
 * organisation - by the signature, not by anything the browser says.
 *
 * The token is a capability for one conversation, bounded in the database by a
 * message allowance and a daily ceiling. Stealing one buys an attacker a few
 * dozen messages on a session that expires, which is the whole design goal.
 */

const VERSION = 'v1'

function secret(): string {
  const value = process.env.ASSISTANT_SESSION_SECRET
  // A short secret is a guessable secret; refuse to sign with one.
  if (!value || value.length < 32) {
    throw new Error('Missing or too short environment variable: ASSISTANT_SESSION_SECRET (32+ chars)')
  }
  return value
}

function sign(payload: string): string {
  return createHmac('sha256', secret()).update(payload).digest('base64url')
}

export function signSessionToken(sessionId: string, expiresAt: Date): string {
  const payload = `${VERSION}.${sessionId}.${Math.floor(expiresAt.getTime() / 1000)}`
  return `${payload}.${sign(payload)}`
}

/** The session id, or null for anything forged, malformed or expired. */
export function verifySessionToken(token: string | null | undefined, now = Date.now()): string | null {
  if (!token || token.length > 200) return null
  const parts = token.split('.')
  if (parts.length !== 4 || parts[0] !== VERSION) return null
  const [version, sessionId, exp, signature] = parts
  if (!/^[0-9a-f-]{36}$/.test(sessionId) || !/^\d{9,11}$/.test(exp)) return null

  const expected = Buffer.from(sign(`${version}.${sessionId}.${exp}`))
  const presented = Buffer.from(signature)
  if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) return null
  if (Number(exp) * 1000 <= now) return null
  return sessionId
}

export function bearerSessionToken(header: string | null): string | null {
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1]?.trim() ?? null
}
