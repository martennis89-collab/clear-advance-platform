import { peopleNames } from '@/lib/marketing/people'
import type { Db } from '@/lib/marketing/service'

/**
 * Names for the people a record mentions. `profiles` is readable by its owner
 * and by platform admins only, so for anyone else most ids stay unresolved -
 * and are shown as "a colleague" rather than as an id nobody can read.
 */
export async function staffNames(db: Db, ids: (string | null | undefined)[]): Promise<(id: string | null | undefined) => string> {
  const wanted = [...new Set(ids.filter((x): x is string => Boolean(x)))]
  const names = new Map<string, string>()
  if (wanted.length) {
    for (const [id, name] of await peopleNames(db)) names.set(id, name)
    const { data } = await db.from('profiles').select('id, email, full_name').in('id', wanted)
    for (const p of (data ?? []) as { id: string; email: string | null; full_name: string | null }[]) names.set(p.id, p.full_name || p.email || 'A colleague')
  }
  return (id) => (id ? (names.get(id) ?? 'A colleague') : '—')
}
