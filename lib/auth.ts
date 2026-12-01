import { notFound, redirect } from 'next/navigation'
import { needsPasswordChange } from '@/lib/password'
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
  /** A login we generated whose first-use password has not been replaced yet. */
  mustChangePassword: boolean
}

/** Where a login still on its generated password is sent before it can do anything else. */
export const CHANGE_PASSWORD_PATH = '/account/password?required=1'

/**
 * Part of the route guards, so the same UX-not-isolation caveat applies: this
 * stops a person wandering the dashboard on a password we generated, it is not
 * what protects the data.
 */
function requirePasswordChosen(session: SessionUser): void {
  if (session.mustChangePassword) redirect(CHANGE_PASSWORD_PATH)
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

  return {
    id: user.id,
    email: user.email ?? null,
    profile: (profile as Profile) ?? null,
    mustChangePassword: needsPasswordChange(user.app_metadata),
  }
}

export async function requirePlatformAdmin(): Promise<SessionUser> {
  const session = await getSessionUser()
  if (!session) redirect('/login?next=/admin')
  requirePasswordChosen(session)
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

/**
 * Who may void a sale. A void takes revenue out of the dashboard and stops an
 * unsent Purchase, so it is an administrative act: platform admins and an
 * organisation's owner or admin. A plain member (a receptionist) can record a
 * sale but not undo one. RLS enforces the same rule (migration 0038).
 */
export function canVoidSale({ session, role }: Pick<OrgContext, 'session' | 'role'>): boolean {
  return Boolean(session.profile?.is_platform_admin || role === 'owner' || role === 'admin')
}

export async function requireOrgMember(slug: string): Promise<OrgContext> {
  const session = await getSessionUser()
  if (!session) redirect(`/login?next=/o/${encodeURIComponent(slug)}`)
  requirePasswordChosen(session)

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

/** Mutation guard for voiding a sale. See canVoidSale. */
export async function requireSaleVoider(slug: string): Promise<OrgContext> {
  const context = await requireOrgMember(slug)
  if (!canVoidSale(context)) throw new Error('forbidden')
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
  if (slug) return `/o/${slug}`

  // Agency marketing staff who are not platform admins and belong to no clinic:
  // their place is the Marketing OS. Someone who is not marketing staff reads
  // no row here, and an error (the table not migrated yet) is also "no".
  const { data: staff } = await supabase
    .from('mkt_staff')
    .select('active')
    .eq('user_id', session.id)
    .maybeSingle()
  return staff?.active ? '/marketing' : '/no-access'
}

/**
 * Language for pages that sit outside any one organisation (the account page).
 * Platform operators use the English console; a client sees their own clinic's
 * language, which RLS already limits to organisations they belong to.
 */
export async function localeFor(session: SessionUser): Promise<'bg' | 'en'> {
  if (session.profile?.is_platform_admin) return 'en'

  const supabase = await createSupabaseServerClient()
  const { data } = await supabase.from('organizations').select('locale').order('name').limit(1)
  return data?.[0]?.locale === 'en' ? 'en' : 'bg'
}
