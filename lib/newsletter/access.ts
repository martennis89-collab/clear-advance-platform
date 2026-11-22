import { requireOrgMember, type OrgContext } from '@/lib/auth'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { NewsletterSettings } from './domain'
import { getSettings, type Db } from './service'

/**
 * Who is looking at a clinic's newsletter, for the screens.
 *
 * For showing the right buttons only. What anyone may actually read or change
 * is decided by row level security and the guard triggers of migration 0036:
 * a button shown by mistake would still be refused by the database.
 */
export interface EducationContext extends OrgContext {
  db: Db
  settings: NewsletterSettings | null
  /** The clinic's own decision-makers: approve, configure, erase. */
  isOwner: boolean
  /** May work the list and prepare issues: clinic staff who are not viewers, or an assigned agency manager. */
  canWork: boolean
  /** A Clear Advance user rather than one of the clinic's. */
  isAgency: boolean
  /** An agency user who has been put on this clinic. Without it they see no subscriber here. */
  assigned: boolean
  /** May approve an issue: an owner, or the assigned manager of a clinic that delegated approval. */
  canApprove: boolean
  t: (bg: string, en: string) => string
}

export async function educationContext(slug: string): Promise<EducationContext> {
  const context = await requireOrgMember(slug)
  const db = await createSupabaseServerClient()
  let settings: NewsletterSettings | null = null
  try {
    settings = await getSettings(db, context.organization.id)
  } catch {
    // The tables are not in this database yet. Same answer as "not switched on".
  }
  const isAgency = Boolean(context.session.profile?.is_platform_admin) && !context.role
  let assigned = false
  if (isAgency) {
    const { data } = await db.from('newsletter_agency_assignments').select('user_id').eq('organization_id', context.organization.id).eq('user_id', context.session.id).maybeSingle()
    assigned = !!data
  }
  const isOwner = context.role === 'owner' || context.role === 'admin'
  const en = context.organization.locale === 'en'
  return {
    ...context,
    db,
    settings,
    isOwner,
    canWork: isOwner || context.role === 'member' || assigned,
    isAgency,
    assigned,
    canApprove: isOwner || (assigned && settings?.approval_policy === 'delegated'),
    t: (bg, english) => (en ? english : bg),
  }
}
