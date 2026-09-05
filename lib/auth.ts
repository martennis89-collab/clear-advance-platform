import { notFound, redirect } from 'next/navigation'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Organization, OrgRole, Profile } from '@/lib/types'

/**
 * Route guards.
 *
 * These exist for user experience - sending the right person to the right page.
 * They are NOT the isolation boundary: RLS is. Every query below runs as the
 * signed-in user, so a guard that was somehow wrong would still return no rows.
 */

export interface SessionUser {
  id: string
  email: string | null
  profile: Profile | null
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const supabase = await createSupabaseServerClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return null

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .maybeSingle()

  return { id: user.id, email: user.email ?? null, profile: (profile as Profile) ?? null }
}

export async function requirePlatformAdmin(): Promise<SessionUser> {
  const session = await getSessionUser()
  if (!session) redirect('/login?next=/admin')
  // A clinic user asking for /admin gets a 404, not a "forbidden" - there is no
  // reason to confirm that a platform console exists.
  if (!session.profile?.is_platform_admin) notFound()
  return session
}

export interface OrgContext {
  session: SessionUser
  organization: Organization
  role: OrgRole | null
}

/** Platform admins and non-viewer members may change operational data. */
export function canManageOrg({
  session,
  role,
}: Pick<OrgContext, 'session' | 'role'>): boolean {
  return Boolean(
    session.profile?.is_platform_admin ||
      role === 'owner' ||
      role === 'admin' ||
      role === 'member',
  )
}

export async function requireOrgMember(slug: string): Promise<OrgContext> {
  const session = await getSessionUser()
  if (!session) redirect(`/login?next=/o/${encodeURIComponent(slug)}`)

  const supabase = await createSupabaseServerClient()

  // RLS decides this, not us: a non-member simply gets no row back and cannot
  // even learn whether the organisation exists.
  const { data: organization } = await supabase
    .from('organizations')
    .select('*')
    .eq('slug', slug)
    .maybeSingle()
  if (!organization) notFound()

  const { data: membership } = await supabase
    .from('organization_members')
    .select('role')
    .eq('organization_id', organization.id)
    .eq('user_id', session.id)
    .maybeSingle()

  return {
    session,
    organization: organization as Organization,
    role: (membership?.role as OrgRole) ?? null,
  }
}

/** Mutation guard for Server Actions. RLS independently enforces the same rule. */
export async function requireOrgOperator(slug: string): Promise<OrgContext> {
  const context = await requireOrgMember(slug)
  if (!canManageOrg(context)) throw new Error('forbidden')
  return context
}

/** Where a signed-in user belongs: the platform console, or their own client. */
export async function landingPathFor(session: SessionUser): Promise<string> {
  if (session.profile?.is_platform_admin) return '/admin'

  const supabase = await createSupabaseServerClient()
  const { data } = await supabase
    .from('organizations')
    .select('slug')
    .order('name')
    .limit(1)

  const slug = data?.[0]?.slug
  return slug ? `/o/${slug}` : '/no-access'
}
