import { notFound, redirect } from 'next/navigation'
import { CHANGE_PASSWORD_PATH, getSessionUser, type SessionUser } from '@/lib/auth'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { MktPermission, MktRole } from './types'

/**
 * Who may open the Marketing OS, and what they may do in it.
 *
 * As everywhere in this application, these guards are for sending people to
 * the right page. What actually decides is the database: row level security
 * on every mkt_ table asks app.is_mkt_staff() and app.mkt_can(), and the
 * approval triggers ask again. The matrix below mirrors app.mkt_can so a
 * screen can hide a button the database would refuse anyway.
 */

const MATRIX: Record<MktRole, MktPermission[]> = {
  owner: ['write', 'approve', 'publish_master', 'admin'],
  director: ['write', 'approve', 'publish_master', 'admin'],
  strategist: ['write', 'approve'],
  producer: ['write'],
  analyst: ['write'],
  assistant: ['write'],
  reviewer: [],
}

export function roleCan(role: MktRole, permission: MktPermission): boolean {
  return MATRIX[role].includes(permission)
}

export interface MarketingContext {
  session: SessionUser
  role: MktRole
  can: (permission: MktPermission) => boolean
  db: Awaited<ReturnType<typeof createSupabaseServerClient>>
}

/** Null when the migration is not applied or the person is not marketing staff. */
export async function getMarketingContext(): Promise<MarketingContext | 'no-session' | 'not-staff' | 'not-migrated'> {
  const session = await getSessionUser()
  if (!session) return 'no-session'
  if (session.mustChangePassword) redirect(CHANGE_PASSWORD_PATH)
  const db = await createSupabaseServerClient()

  let role: MktRole | null = session.profile?.is_platform_admin ? 'owner' : null
  const { data, error } = await db.from('mkt_staff').select('role, active').eq('user_id', session.id).maybeSingle()
  // PostgREST answers PGRST205 / 42P01 for a table that is not there.
  if (error && (error.code === 'PGRST205' || error.code === '42P01')) return 'not-migrated'
  if (!role && data?.active) role = data.role as MktRole
  if (!role) return 'not-staff'
  return { session, role, can: (permission) => roleCan(role, permission), db }
}

/**
 * Page and action guard. A person who is not marketing staff gets a 404, for
 * the same reason a clinic user asking for /admin does: there is nothing to
 * confirm to them.
 */
export async function requireMarketing(permission?: MktPermission): Promise<MarketingContext> {
  const context = await getMarketingContext()
  if (context === 'no-session') redirect('/login?next=/marketing')
  if (context === 'not-staff') notFound()
  // Deployed code can arrive before its migration. Say so where an operator will see it.
  if (context === 'not-migrated') redirect('/admin?marketing=not-migrated')
  if (permission && !context.can(permission)) throw new Error('forbidden')
  return context
}
