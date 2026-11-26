import { notFound } from 'next/navigation'
import { peopleNames } from '@/lib/marketing/people'
import { MarketingError, list, type Db } from '@/lib/marketing/service'
import type { Client, Staff } from '@/lib/marketing/types'
import type { OrgRow } from './fields'

/**
 * Reads the client pages and their actions share. Everything runs as the
 * signed-in member of staff; nothing here widens what they can see.
 */

export async function findClient(db: Db, code: string): Promise<Client> {
  const { data } = await db.from('mkt_clients').select('*').eq('code', code.toUpperCase()).maybeSingle()
  if (!data) notFound()
  return data as Client
}

/** Organisation names, through the one RPC that gives marketing staff names and nothing else. */
export async function organisations(db: Db): Promise<OrgRow[]> {
  const { data, error } = await db.rpc('mkt_organizations')
  if (error) throw new Error(`organisations: ${error.message}`)
  return (data ?? []) as OrgRow[]
}

/**
 * The organisation a form asked to link, checked: it must be one the RPC
 * returns and must not already belong to another client. Empty means none.
 */
export async function chosenOrganisation(db: Db, raw: string, clientId: string | null): Promise<string | null> {
  if (!raw) return null
  const orgs = await organisations(db)
  const org = orgs.find((o) => o.id === raw)
  if (!org) throw new MarketingError('That organisation does not exist.')
  const holder = await list<{ id: string; name: string }>(db.from('mkt_clients').select('id, name').eq('organization_id', org.id), 'linked client')
  const other = holder.find((c) => c.id !== clientId)
  if (other) throw new MarketingError(`"${org.name}" is already linked to ${other.name}.`)
  return org.id
}

export interface Person { id: string; label: string }

/**
 * Who can own a client: active marketing staff, and platform admins where the
 * caller is allowed to read them. A profile the caller cannot read shows as a
 * short id rather than being left out, so an existing owner never vanishes.
 */
export async function people(db: Db, selfId: string, selfEmail: string | null, also: (string | null)[] = []): Promise<Person[]> {
  const staff = await list<Staff>(db.from('mkt_staff').select('user_id, role, active').eq('active', true), 'staff')
  const { data: admins } = await db.from('profiles').select('id').eq('is_platform_admin', true)
  const shared = await peopleNames(db)
  const ids = [...new Set([selfId, ...staff.map((s) => s.user_id), ...(admins ?? []).map((a) => String(a.id)), ...shared.keys(), ...also.filter((x): x is string => Boolean(x))])]
  const { data: profiles } = await db.from('profiles').select('id, email, full_name').in('id', ids)
  const known = new Map((profiles ?? []).map((p) => [String(p.id), (p.full_name as string | null) || (p.email as string | null) || null]))
  return ids
    .map((id) => ({ id, label: known.get(id) ?? shared.get(id) ?? (id === selfId ? selfEmail : null) ?? `Staff ${id.slice(0, 8)}` }))
    .sort((a, b) => a.label.localeCompare(b.label))
}
