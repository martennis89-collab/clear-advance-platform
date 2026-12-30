import Link from 'next/link'
import { LeadsTable } from '@/components/LeadsTable'
import { requireOrgMember } from '@/lib/auth'
import { firstQualifiedAt, monthLabel, monthRange, parseMonth, recentMonths } from '@/lib/leads/month'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Lead } from '@/lib/types'

export const dynamic = 'force-dynamic'

// A month of leads is shown whole, so the count under it can be used for the
// accounts. Far above what one clinic receives in a month; if it is ever
// reached the page says so rather than showing a short count as if complete.
const MONTH_LIMIT = 2000

export default async function OrgLeadsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>
  searchParams: Promise<{ erased?: string; month?: string; stage?: string }>
}) {
  const { org } = await params
  const query = await searchParams
  const { erased } = query
  const { organization } = await requireOrgMember(org)
  const en = organization.locale === 'en'
  const locale = en ? 'en' : 'bg'
  const t = (bg: string, english: string) => (en ? english : bg)

  const month = parseMonth(query.month)
  const range = month ? monthRange(month, organization.timezone) : null
  const onlyQualified = query.stage === 'qualified'

  const supabase = await createSupabaseServerClient()

  // The eq() is belt and braces: RLS already restricts this to the caller's own
  // organisation. Both layers say the same thing on purpose.
  let leadQuery = supabase
    .from('leads')
    .select('*')
    .eq('organization_id', organization.id)
    .order('created_at', { ascending: false })
  // By when the lead came in, in the clinic's own month.
  if (range) leadQuery = leadQuery.gte('created_at', range.from).lt('created_at', range.to).limit(MONTH_LIMIT)
  else leadQuery = leadQuery.limit(200)
  const { data: leadRows } = await leadQuery
  let leads = (leadRows ?? []) as Lead[]
  const truncated = !!range && leads.length >= MONTH_LIMIT

  // "Qualified" = reached that stage at some point, not "is in it now": a lead
  // that has since been booked or won was still a qualified lead.
  let qualifiedAt: Map<string, string> | null = null
  if (onlyQualified) {
    let historyQuery = supabase
      .from('lead_status_history')
      .select('lead_id, to_status, created_at')
      .eq('organization_id', organization.id)
      .eq('to_status', 'qualified')
      .order('created_at', { ascending: true })
      .limit(10000)
    // A lead cannot be qualified before it exists.
    if (range) historyQuery = historyQuery.gte('created_at', range.from)
    const { data: historyRows } = await historyQuery
    qualifiedAt = firstQualifiedAt((historyRows ?? []) as Array<{ lead_id: string; to_status: string; created_at: string }>)
    const reached = qualifiedAt
    leads = leads.filter((lead) => reached.has(lead.id) || lead.status === 'qualified')
  }

  const months = recentMonths(new Date().toISOString(), organization.timezone)
  if (month && !months.includes(month)) months.push(month)
  const filtered = !!range || onlyQualified

  return (
    <section className="flex flex-col gap-6">
      <h1 className="text-lg font-medium tracking-tight">{en ? 'Enquiries' : 'Запитвания'}</h1>
      {erased ? (
        <p className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm">
          {organization.locale === 'en'
            ? 'Erased. Conversions Meta has already accepted are not retracted by this — that is a separate request to Meta.'
            : 'Изтрито. Конверсии, които Meta вече е приела, не се оттеглят от това — иска се отделно от Meta.'}
        </p>
      ) : null}

      <form method="get" className="flex flex-wrap items-end gap-3 text-sm" data-testid="lead-month-filter">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-[var(--color-muted)]">{t('Получени през', 'Received in')}</span>
          <select name="month" defaultValue={month ?? ''} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1.5">
            <option value="">{t('Последните 200', 'Latest 200')}</option>
            {months.map((m) => (
              <option key={m} value={m}>{monthLabel(m, locale)}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-[var(--color-muted)]">{t('Етап', 'Stage')}</span>
          <select name="stage" defaultValue={onlyQualified ? 'qualified' : ''} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1.5">
            <option value="">{t('Всички', 'All')}</option>
            <option value="qualified">{t('Квалифицирани', 'Qualified')}</option>
          </select>
        </label>
        <button type="submit" className="rounded border border-[var(--color-line)] px-3 py-1.5">{t('Покажи', 'Show')}</button>
        {filtered ? (
          <Link href={`/o/${organization.slug}/leads`} className="py-1.5 underline underline-offset-4">{t('Изчисти', 'Clear')}</Link>
        ) : null}
      </form>

      {filtered ? (
        <p className="text-sm" data-testid="lead-month-count">
          <strong className="font-medium">{leads.length}</strong>{' '}
          {onlyQualified
            ? t(leads.length === 1 ? 'квалифицирано запитване' : 'квалифицирани запитвания', leads.length === 1 ? 'qualified enquiry' : 'qualified enquiries')
            : t(leads.length === 1 ? 'запитване' : 'запитвания', leads.length === 1 ? 'enquiry' : 'enquiries')}
          {month && range
            ? t(`, получени през ${monthLabel(month, locale)}`, ` received in ${monthLabel(month, locale)}`)
            : t(' сред последните 200 получени', ' among the latest 200 received')}
          {onlyQualified ? (
            <span className="block text-xs text-[var(--color-muted)]">
              {t(
                'Броят се запитванията, достигнали етап „Квалифициран“, включително тези, които след това са преминали към следващ етап. Месецът е по датата на получаване, не по датата на квалифициране.',
                'Counts enquiries that reached the Qualified stage, including those that have since moved on. The month is the month the enquiry was received, not the month it was qualified.',
              )}
            </span>
          ) : null}
          {truncated ? (
            <span className="block text-xs text-red-700">
              {t(`Показани са първите ${MONTH_LIMIT}; броят не е пълен.`, `Only the first ${MONTH_LIMIT} are shown; the count is not complete.`)}
            </span>
          ) : null}
        </p>
      ) : null}

      <LeadsTable
        leads={leads}
        timezone={organization.timezone}
        locale={organization.locale}
        orgSlug={organization.slug}
        qualifiedAt={qualifiedAt ? Object.fromEntries(qualifiedAt) : undefined}
        emptyText={filtered ? t('Няма запитвания за този избор.', 'No enquiries match this selection.') : undefined}
      />
    </section>
  )
}
