import { CommerceOrders } from '@/components/CommerceOrders'
import Link from 'next/link'
import { requireOrgMember } from '@/lib/auth'
import { loadFunnelSummaries } from '@/lib/funnel'
import { formatMoney } from '@/lib/money'
import { LOST, PIPELINE, STATUS_BG, STATUS_EN, STATUS_TONE } from '@/lib/pipeline'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

/**
 * The funnel, which is the point of the whole platform.
 *
 * Every stage after "Нов" is a conversion event the ad platforms cannot see
 * today. Counting them here is the first step towards sending them back.
 */
export default async function OrgPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const { organization } = await requireOrgMember(org)

  if (organization.client_type === 'ecommerce') return <CommerceOrders org={organization}/>

  const supabase = await createSupabaseServerClient()
  // Counted in Postgres (0034): right past 1,000 leads, real leads only.
  const summary = (await loadFunnelSummaries(supabase, organization.id))?.get(organization.id) ?? null

  const en = organization.locale === 'en'
  const t = (bg: string, english: string) => en ? english : bg
  const statuses = en ? STATUS_EN : STATUS_BG
  // Unavailable is shown as a dash, never as 0: a zero would be a claim about
  // the clinic that we could not check.
  const figure = (value: number | undefined) => summary ? String(value ?? 0) : '—'

  // Patient follow-up is per client and off by default. An error here (the
  // table not migrated yet) is the same as "off": no link.
  const { data: followups } = await supabase
    .from('followup_settings')
    .select('enabled')
    .eq('organization_id', organization.id)
    .maybeSingle()

  // The weekly newsletter, likewise per client and off by default.
  const { data: education } = await supabase
    .from('newsletter_settings')
    .select('enabled')
    .eq('organization_id', organization.id)
    .maybeSingle()

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Общ преглед', 'Overview')}</h1>
        {summary ? (
          <p className="text-sm text-[var(--color-muted)]">
            {summary.leads} {t('запитвания общо', 'total enquiries')}
            {summary.byStatus[LOST] > 0 ? ` · ${summary.byStatus[LOST]} ${t('загубени', 'lost')}` : ''}
            {summary.testLeads > 0
              ? ` · ${t(`още ${summary.testLeads} тестови, не се броят`, `${summary.testLeads} test, not counted`)}`
              : ''}
          </p>
        ) : null}
      </div>

      {summary ? null : (
        <p className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="summary-unavailable">
          {t(
            'Статистиката не можа да се зареди в момента. Нищо не е изгубено; презаредете страницата след малко.',
            'The statistics could not be loaded just now. Nothing is lost; reload the page in a moment.',
          )}
        </p>
      )}

      <div className="w-fit rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-6 py-5">
        <p className="text-xs uppercase tracking-wide text-[var(--color-muted)]">
          {t('Приход от спечелени', 'Won revenue')}
        </p>
        {!summary ? (
          <p className="mt-1 text-3xl font-medium tabular-nums">—</p>
        ) : summary.sales > 0 ? (
          <p className="mt-1 text-3xl font-medium tabular-nums">
            {formatMoney(summary.revenueMinor, organization.currency, organization.locale)}
          </p>
        ) : (
          <p className="mt-1 text-sm text-[var(--color-muted)]" data-testid="no-sales">
            {t('Няма записани продажби', 'No sales recorded')}
          </p>
        )}
        {summary && summary.wonWithoutSale > 0 ? (
          <p className="mt-2 max-w-xs text-xs text-amber-900" data-testid="won-without-sale-count">
            {t(
              `${summary.wonWithoutSale} спечелени без записана продажба: приходът им липсва.`,
              `${summary.wonWithoutSale} won without a recorded sale: their revenue is missing.`,
            )}
          </p>
        ) : null}
        {summary && summary.otherCurrencySales > 0 ? (
          <p className="mt-2 max-w-xs text-xs text-[var(--color-muted)]">
            {t(
              `${summary.otherCurrencySales} продажби в друга валута не са включени.`,
              `${summary.otherCurrencySales} sales in another currency are not included.`,
            )}
          </p>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {PIPELINE.map((stage) => (
          <div key={stage} className={`rounded border px-4 py-4 ${STATUS_TONE[stage]}`}>
            <p className="text-xs uppercase tracking-wide opacity-80">{statuses[stage]}</p>
            <p className="mt-1 text-2xl font-medium tabular-nums">{figure(summary?.byStatus[stage])}</p>
          </div>
        ))}
      </div>

      <Link
        href={`/o/${organization.slug}/leads`}
        className="w-fit text-sm underline underline-offset-4"
      >
        {t('Вижте всички запитвания', 'View all enquiries')}
      </Link>
      {education?.enabled ? (
        <Link
          href={`/o/${organization.slug}/education`}
          className="w-fit text-sm underline underline-offset-4"
        >
          {t('Обучение на пациентите — седмичен бюлетин', 'Patient education — weekly newsletter')}
        </Link>
      ) : null}
      {followups?.enabled ? (
        <Link
          href={`/o/${organization.slug}/follow-ups`}
          className="w-fit text-sm underline underline-offset-4"
        >
          {t('Задачи и оперативни съобщения (по-стар модул)', 'Tasks and operational messages (earlier module)')}
        </Link>
      ) : null}
    </section>
  )
}
