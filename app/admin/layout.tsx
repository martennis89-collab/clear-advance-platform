import { TopBar } from '@/components/TopBar'
import { requirePlatformAdmin } from '@/lib/auth'

export const dynamic = 'force-dynamic'

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requirePlatformAdmin()

  return (
    <>
      <TopBar
        title="Clear Advance"
        subtitle="Platform console"
        href="/admin"
        email={session.email}
      />
      <main className="mx-auto max-w-5xl px-6 py-8">{children}</main>
    </>
  )
}
