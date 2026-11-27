import type { Db } from './service'

/**
 * Colleagues' names, for marketing staff who are not platform admins.
 *
 * `profiles` is readable by its owner and by platform admins only, and that
 * is right: it also holds every clinic user. `mkt_people()` returns just a
 * name for marketing staff and platform admins, to marketing staff, and never
 * an e-mail address. A failure is "no names", not an error.
 */
export async function peopleNames(db: Db): Promise<Map<string, string>> {
  const { data } = await db.rpc('mkt_people')
  return new Map(((data ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]))
}
