import { CommerceOrders } from '@/components/CommerceOrders'
import Link from 'next/link'
import { requireOrgMember } from '@/lib/auth'
import { formatMoney, sumMinor } from '@/lib/money'
import { LOST, PIPELINE, STATUS_BG, STATUS_EN, STATUS_TONE } from '@/lib/pipeline'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { LeadStatus } from '@/lib/types'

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
  const [{ data: rows }, { data: saleRows }] = await Promise.all([
    supabase.from('leads').select('status').eq('organization_id', organization.id),
    supabase.from('sales').select('amount_minor').eq('organization_id', organization.id).is('voided_at', null),
  ])

  const counts = new Map<LeadStatus, number>()
  for (const row of rows ?? []) {
    const status = row.status as LeadStatus
    counts.set(status, (counts.get(status) ?? 0) + 1)
  }

  const en = organization.locale === 'en'
  const t = (bg: string, english: string) => en ? english : bg
  const statuses = en ? STATUS_EN : STATUS_BG
  const total = rows?.length ?? 0
  const lost = counts.get(LOST) ?? 0
  const revenueMinor = sumMinor((saleRows ?? []).map((sale) => sale.amount_minor))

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
        <p className="text-sm text-[var(--color-muted)]">
          {total} {t('запитвания общо', 'total enquiries')}
          {lost > 0 ? ` · ${lost} ${t('загубени', 'lost')}` : ''}
        </p>
      </div>

      <div className="w-fit rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-6 py-5">
        <p className="text-xs uppercase tracking-wide text-[var(--color-muted)]">
          {t('Приход от спечелени', 'Won revenue')}
        </p>
        <p className="mt-1 text-3xl font-medium tabular-nums">
          {formatMoney(revenueMinor, organization.currency, organization.locale)}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {PIPELINE.map((stage) => (
          <div key={stage} className={`rounded border px-4 py-4 ${STATUS_TONE[stage]}`}>
            <p className="text-xs uppercase tracking-wide opacity-80">{statuses[stage]}</p>
            <p className="mt-1 text-2xl font-medium tabular-nums">{counts.get(stage) ?? 0}</p>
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
