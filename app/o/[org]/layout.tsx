import { TopBar } from '@/components/TopBar'
import { requireOrgMember } from '@/lib/auth'

export const dynamic = 'force-dynamic'

export default async function OrgLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ org: string }>
}) {
  const { org } = await params
  const { session, organization } = await requireOrgMember(org)

  return (
    <div lang={organization.locale}>
      <TopBar
        title={organization.name}
        subtitle="Clear Advance"
        signOutLabel={organization.locale === 'en' ? 'Sign out' : 'Изход'}
        passwordLabel={organization.locale === 'en' ? 'Password' : 'Парола'}
        href={`/o/${organization.slug}`}
        email={session.email}
      />
      <main className="mx-auto max-w-5xl px-6 py-8">{children}</main>
    </div>
  )
}
