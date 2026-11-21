import type { Db } from './store'

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUnsubscribeToken = (token: string): boolean => TOKEN.test(token)

/**
 * The lead an unsubscribe link belongs to, or null. The token is random, lives
 * only in that person's own e-mail, and is the only thing a visitor holds.
 *
 * Deliberately not in a "use server" file: every export of one is an endpoint,
 * and this lookup is not something to offer as one.
 */
export async function leadForToken(db: Db, token: string): Promise<{ organization_id: string; lead_id: string } | null> {
  if (!isUnsubscribeToken(token)) return null
  const { data } = await db.from('lead_followups').select('organization_id, lead_id').eq('unsubscribe_token', token).maybeSingle()
  return data ?? null
}
