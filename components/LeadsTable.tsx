import Link from 'next/link'
import { StatusBadge } from '@/components/StatusBadge'
import type { Lead } from '@/lib/types'

type Locale = 'bg' | 'en'

const COPY = {
  bg: {
    empty: 'Все още няма запитвания. Появяват се тук в момента, в който страницата изпрати такова.',
    received: 'Получено',
    name: 'Име',
    phone: 'Телефон',
    email: 'Имейл',
    campaign: 'Кампания',
    direct: 'Директно',
    stage: 'Етап',
    chat: 'Чат',
    chatTitle: 'Запитване през чат асистента',
    test: 'Тест',
    testTitle: 'Тестово запитване: не се брои в статистиката',
    noSale: 'Без продажба',
    noSaleTitle: 'Спечелен, но без записана продажба: приходът липсва',
    intlLocale: 'bg-BG',
  },
  en: {
    empty: 'No leads yet. They appear here the moment the landing page sends one.',
    received: 'Received',
    name: 'Name',
    phone: 'Phone',
    email: 'Email',
    campaign: 'Campaign',
    direct: 'Direct',
    stage: 'Stage',
    chat: 'Chat',
    chatTitle: 'Enquiry made through the chat assistant',
    test: 'Test',
    testTitle: 'Test lead: not counted in statistics',
    noSale: 'No sale',
    noSaleTitle: 'Won, but no sale recorded: revenue is missing',
    intlLocale: 'en-GB',
  },
} as const

/**
 * Shared by the clinic's own list and the Clear Advance console. The clinic
 * reads Bulgarian; we read English. Same rows, same RLS, different labels.
 */
export function LeadsTable({
  leads,
  timezone,
  locale = 'en',
  orgSlug,
  wonWithoutSale,
}: {
  leads: Lead[]
  timezone: string
  locale?: Locale
  /** When set, each row links through to the lead. */
  orgSlug?: string
  /** Leads that are Won with no active sale, marked as missing revenue. */
  wonWithoutSale?: ReadonlySet<string>
}) {
  const copy = COPY[locale]

  if (leads.length === 0) {
    return <p className="text-sm text-[var(--color-muted)]">{copy.empty}</p>
  }

  const formatter = new Intl.DateTimeFormat(copy.intlLocale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timezone,
  })

  return (
    <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
      <table className="w-full min-w-[52rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-[var(--color-line)] text-left text-xs uppercase tracking-wide text-[var(--color-muted)]">
            <th className="px-4 py-3 font-medium">{copy.received}</th>
            <th className="px-4 py-3 font-medium">{copy.name}</th>
            <th className="px-4 py-3 font-medium">{copy.phone}</th>
            <th className="px-4 py-3 font-medium">{copy.email}</th>
            <th className="px-4 py-3 font-medium">{copy.campaign}</th>
            <th className="px-4 py-3 font-medium">{copy.stage}</th>
          </tr>
        </thead>
        <tbody>
          {leads.map((lead) => (
            <tr key={lead.id} className="border-b border-[var(--color-line)] last:border-0">
              <td className="whitespace-nowrap px-4 py-3 text-[var(--color-muted)]">
                {formatter.format(new Date(lead.created_at))}
              </td>
              <td className="px-4 py-3">
                {orgSlug ? (
                  <Link
                    href={`/o/${orgSlug}/leads/${lead.id}`}
                    className="underline underline-offset-4"
                  >
                    {lead.name}
                  </Link>
                ) : (
                  lead.name
                )}
                {/* How the enquiry was made, not what brought the visitor:
                    the campaign column still says that. */}
                {lead.source === 'chatbot' ? (
                  <span
                    title={copy.chatTitle}
                    className="ml-2 rounded border border-[var(--color-line)] px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[var(--color-muted)]"
                  >
                    {copy.chat}
                  </span>
                ) : null}
                {lead.is_test ? (
                  <span
                    className="ml-2 rounded border border-[var(--color-line)] px-1.5 py-0.5 text-xs text-[var(--color-muted)]"
                    title={copy.testTitle}
                  >
                    {copy.test}
                  </span>
                ) : null}
              </td>
              <td className="whitespace-nowrap px-4 py-3">
                <a href={`tel:${lead.phone_e164}`} className="underline underline-offset-4">
                  {lead.phone_e164}
                </a>
              </td>
              <td className="px-4 py-3">{lead.email ?? '—'}</td>
              <td className="px-4 py-3 text-[var(--color-muted)]">
                {[lead.utm_source, lead.utm_campaign].filter(Boolean).join(' · ') || copy.direct}
              </td>
              <td className="px-4 py-3">
                <StatusBadge status={lead.status} locale={locale} />
                {wonWithoutSale?.has(lead.id) ? (
                  <span
                    className="ml-2 whitespace-nowrap text-xs text-amber-800"
                    title={copy.noSaleTitle}
                    data-testid="won-without-sale-row"
                  >
                    {copy.noSale}
                  </span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
