import type { Metadata } from 'next'
import { Shell } from '@/components/marketing/Shell'
import { requireMarketing } from '@/lib/marketing/access'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'ClearAdvance Marketing OS', robots: { index: false, follow: false } }

/**
 * The agency's marketing workspace. Open to marketing staff: platform admins,
 * and anyone listed in mkt_staff. No clinic user reaches it, and a member of
 * marketing staff who is not a platform admin reaches nothing else of /admin.
 */
export default async function MarketingLayout({ children }: { children: React.ReactNode }) {
  const { session, role, db } = await requireMarketing()
  const [{ data: clients }, { data: views }, { count }] = await Promise.all([
    db.from('mkt_clients').select('code, name').neq('status', 'archived').order('name'),
    db.from('mkt_saved_views').select('id, name, href').order('created_at', { ascending: false }).limit(8),
    db.from('mkt_notifications').select('id', { count: 'exact', head: true }).eq('user_id', session.id).is('read_at', null),
  ])
  return (
    <Shell
      email={session.email}
      role={role}
      isPlatformAdmin={Boolean(session.profile?.is_platform_admin)}
      clients={(clients ?? []) as { code: string; name: string }[]}
      savedViews={(views ?? []) as { id: string; name: string; href: string }[]}
      unread={count ?? 0}
    >
      {children}
    </Shell>
  )
}
