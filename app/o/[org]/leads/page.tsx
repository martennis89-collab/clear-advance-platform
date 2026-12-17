import { LeadsTable } from '@/components/LeadsTable'
import { Pager } from '@/components/Pager'
import { requireOrgMember } from '@/lib/auth'
import { loadLeadPage } from '@/lib/lead-list'
import { pageParam } from '@/lib/pagination'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export default async function OrgLeadsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>
  searchParams: Promise<{ erased?: string; page?: string }>
}) {
  const { org } = await params
  const { erased, page } = await searchParams
  const { organization } = await requireOrgMember(org)
  const en = organization.locale === 'en'

  const supabase = await createSupabaseServerClient()
  const list = await loadLeadPage(supabase, organization.id, pageParam(page))
  const basePath = `/o/${organization.slug}/leads`

  return (
    <section className="flex flex-col gap-6">
      <h1 className="text-lg font-medium tracking-tight">{en ? 'Enquiries' : 'Запитвания'}</h1>
      {erased ? (
        <p className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm">
          {en
            ? 'Erased. Conversions Meta has already accepted are not retracted by this — that is a separate request to Meta.'
            : 'Изтрито. Конверсии, които Meta вече е приела, не се оттеглят от това — иска се отделно от Meta.'}
        </p>
      ) : null}
      {list ? (
        <>
          <LeadsTable
            leads={list.leads}
            timezone={organization.timezone}
            locale={organization.locale}
            orgSlug={organization.slug}
            wonWithoutSale={list.wonWithoutSale}
          />
          <Pager window={list.window} basePath={basePath} locale={organization.locale} />
        </>
      ) : (
        <p className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="leads-unavailable">
          {en
            ? 'The enquiries could not be loaded just now. Nothing is lost; reload the page in a moment.'
            : 'Запитванията не можаха да се заредят в момента. Нищо не е изгубено; презаредете страницата след малко.'}
        </p>
      )}
    </section>
  )
}
