import { peopleNames } from '@/lib/marketing/people'
import { list, type Db } from '@/lib/marketing/service'
import { CAMPAIGN_STATUSES, type Campaign } from '@/lib/marketing/types'

/**
 * What a campaign plan is made of. Kept out of actions.ts because a
 * 'use server' file may export only actions, and both the pages and the
 * actions need these lists to agree.
 */

export const PLATFORMS: [string, string][] = [['meta', 'Meta'], ['google', 'Google'], ['tiktok', 'TikTok'], ['other', 'Other']]

// The workflow vocabulary lives with the Campaign type; it is re-exported here for the pages that import it from the plan.
export { CAMPAIGN_STATUSES }

/** Recorded from the platform and not taken into our approval workflow: externally live, not internally approved. */
export const isExternal = (c: Pick<Campaign, 'origin' | 'adopted_at'>): boolean => c.origin === 'external' && !c.adopted_at

/** Every item is a question a person answers by looking, not something this application can check. */
export const CHECKLIST: [string, string][] = [
  ['landing_live', 'Landing page is live and matches the ads'],
  ['conversion_tested', 'Conversion event is configured and tested'],
  ['consent_respected', 'Consent / cookie banner is respected'],
  ['constraints_set', 'Geographic and eligibility constraints are set'],
  ['special_category', 'Special ad category has been considered'],
  ['creatives_approved', 'Creatives are approved'],
  ['offer_approved', 'Offer is approved'],
  ['naming_applied', 'Naming convention is applied'],
  ['budget_confirmed', 'Budget is confirmed with the client'],
  ['review_date_set', 'Review date is set'],
  ['followup_owner', 'Follow-up owner is confirmed'],
]

export const STRUCTURE_FIELDS: [string, string][] = [
  ['campaign_structure', 'Campaign structure'],
  ['ad_sets', 'Ad sets'],
  ['placements', 'Placements'],
  ['creatives', 'Creatives'],
  ['enhancements', 'Creative enhancements'],
  ['retargeting', 'Retargeting'],
  ['exceptions', 'Exceptions and reasoning'],
]

/**
 * The agency's default architecture for local dental lead generation on Meta.
 * One consolidated ad set on purpose: an ad set per angle splits a small
 * budget into pieces too small to learn from. A plan may depart from it, and
 * says why under "exceptions".
 */
export const DEFAULT_STRUCTURE: Record<string, string> = {
  campaign_structure: 'One campaign for this treatment and objective.',
  ad_sets: 'One consolidated ad set. Broad local audience within the geographic and eligibility constraints.',
  placements: 'Advantage+ placements where appropriate.',
  creatives: 'Multiple genuinely distinct concepts.',
  enhancements: 'Review each creative enhancement before enabling it.',
  retargeting: 'Only where justified and permitted.',
  exceptions: 'None.',
}

export const checklistDone = (c: Pick<Campaign, 'checklist'>): number => CHECKLIST.filter(([key]) => c.checklist?.[key] === true).length

export const PUBLICATION: [string, string][] = [
  ['not_published', 'Not published'], ['published', 'Published'], ['paused', 'Paused'], ['archived', 'Archived'], ['unknown', 'Unknown'],
]
export const DELIVERY: [string, string][] = [
  ['unknown', 'Unknown'], ['no_delivery', 'No delivery'], ['delivering', 'Delivering'], ['stopped', 'Stopped'],
]

export const labelOf = (pairs: [string, string][], key: string | null | undefined): string => pairs.find(([k]) => k === key)?.[1] ?? (key ?? '—')

export interface Person { id: string; label: string }

/**
 * People a record can be given to. Names come from `profiles` where row level
 * security lets this person read them; otherwise the role stands in, because
 * a select of bare ids helps nobody.
 */
export async function staffOptions(db: Db, me: { id: string; email: string | null }): Promise<Person[]> {
  const staff = await list<{ user_id: string; role: string }>(db.from('mkt_staff').select('user_id, role').eq('active', true), 'staff')
  const shared = await peopleNames(db)
  const ids = [...new Set([me.id, ...staff.map((s) => s.user_id), ...shared.keys()])]
  const { data } = await db.from('profiles').select('id, full_name, email').in('id', ids)
  const names = new Map(((data ?? []) as { id: string; full_name: string | null; email: string | null }[]).map((p) => [p.id, p.full_name || p.email]))
  return ids.map((id) => ({
    id,
    label: names.get(id) || shared.get(id) || (id === me.id ? me.email ?? 'Me' : `${staff.find((s) => s.user_id === id)?.role ?? 'staff'} ${id.slice(0, 4)}`),
  }))
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const uuidOrNull = (value: string | null | undefined): string | null => (value && UUID.test(value) ? value : null)
