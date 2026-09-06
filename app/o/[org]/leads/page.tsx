import { LeadsTable } from '@/components/LeadsTable'
import { requireOrgMember } from '@/lib/auth'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Lead } from '@/lib/types'

export const dynamic = 'force-dynamic'

export default async function OrgLeadsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>
  searchParams: Promise<{ erased?: string }>
}) {
  const { org } = await params
  const { erased } = await searchParams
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
      {erased ? (
        <p className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm">
          {organization.locale === 'en'
            ? 'Erased. Conversions Meta has already accepted are not retracted by this — that is a separate request to Meta.'
            : 'Изтрито. Конверсии, които Meta вече е приела, не се оттеглят от това — иска се отделно от Meta.'}
        </p>
      ) : null}
      <LeadsTable
        leads={(leads ?? []) as Lead[]}
        timezone={organization.timezone}
        locale={organization.locale}
        orgSlug={organization.slug}
      />
    </section>
  )
}
