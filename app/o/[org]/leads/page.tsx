import { LeadsTable } from '@/components/LeadsTable'
import { requireOrgMember } from '@/lib/auth'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Lead } from '@/lib/types'

export const dynamic = 'force-dynamic'

export default async function OrgLeadsPage({
  params,
}: {
  params: Promise<{ org: string }>
}) {
  const { org } = await params
  const { organization } = await requireOrgMember(org)

  const supabase = await createSupabaseServerClient()

  // The eq() is belt and braces: RLS already restricts this to the caller's own
  // organisation. Both layers say the same thing on purpose.
  const { data: leads } = await supabase
    .from('leads')
    .select('*')
    .eq('organization_id', organization.id)
    .order('created_at', { ascending: false })
    .limit(200)

  return (
    <section className="flex flex-col gap-6">
      <h1 className="text-lg font-medium tracking-tight">{organization.locale === 'en' ? 'Enquiries' : 'Запитвания'}</h1>
      <LeadsTable
        leads={(leads ?? []) as Lead[]}
        timezone={organization.timezone}
        locale={organization.locale}
        orgSlug={organization.slug}
      />
    </section>
  )
}
