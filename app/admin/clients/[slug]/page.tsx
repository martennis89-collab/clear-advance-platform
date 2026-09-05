import Link from 'next/link'
import { notFound } from 'next/navigation'
import { LeadsTable } from '@/components/LeadsTable'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Lead, Organization } from '@/lib/types'

export const dynamic = 'force-dynamic'

/** One client, seen from the Clear Advance side. Same data, our chrome. */
export default async function AdminClientPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const supabase = await createSupabaseServerClient()

  const { data: organization } = await supabase
    .from('organizations')
    .select('*')
    .eq('slug', slug)
    .maybeSingle()
  if (!organization) notFound()

  const org = organization as Organization

  const { data: leads } = await supabase
    .from('leads')
    .select('*')
    .eq('organization_id', org.id)
    .order('created_at', { ascending: false })
    .limit(200)

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href="/admin" className="text-xs text-[var(--color-muted)] underline underline-offset-4">
          All clients
        </Link>
        <h1 className="mt-2 text-lg font-medium tracking-tight">{org.name}</h1>
        <p className="text-sm text-[var(--color-muted)]">
          {org.domain ?? 'no domain set'} · {org.currency} · {org.timezone}
        </p>
      </div>

      <LeadsTable leads={(leads ?? []) as Lead[]} timezone={org.timezone} />
    </section>
  )
}
