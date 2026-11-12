import { formatMoney } from '@/lib/money'
import type { Month } from '@/lib/reporting/report'

/**
 * Wording shared by the report page and the monthly email, so a clinic never
 * reads one name for a column on screen and another in its inbox. Plural forms
 * of the pipeline stages in lib/pipeline.ts, because these are counts.
 */
export function reportLabels(locale: 'bg' | 'en') {
  const en = locale === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)
  return {
    title: t('Месечен отчет', 'Monthly report'),
    campaign: t('Кампания', 'Campaign'),
    noCampaign: t('Без кампания', 'No campaign'),
    noCampaignHint: t(
      'Запитвания без идентификатор на кампания: органични, директни или от линк без параметри.',
      'Enquiries without a campaign id: organic, direct, or from a link without tracking parameters.',
    ),
    total: t('Общо', 'Total'),
    spend: t('Разход', 'Spend'),
    leads: t('Запитвания', 'Enquiries'),
    qualified: t('Квалифицирани', 'Qualified'),
    booked: t('Записани часове', 'Booked'),
    attended: t('Явили се', 'Attended'),
    won: t('Спечелени', 'Won'),
    revenue: t('Приход', 'Revenue'),
    perLead: t('Цена / запитване', 'Cost / enquiry'),
    perBooked: t('Цена / записан час', 'Cost / booking'),
    perAttended: t('Цена / явил се', 'Cost / attended'),
    returnOnSpend: t('Приход ÷ разход', 'Revenue ÷ spend'),
    returnOnSpendHint: t(
      'Изчислено от прихода, който клиниката е отбелязала в Clear Advance.',
      'Calculated from the revenue the clinic recorded in Clear Advance.',
    ),
    cohortNote: (asOf: string) =>
      t(
        `Запитванията, получени през месеца, и всичко, което се е случило с тях до ${asOf}. Числата растат, докато пациентите записват час и идват.`,
        `Enquiries received during the month, and everything that happened to them up to ${asOf}. The numbers grow as patients book and attend.`,
      ),
    currencyMismatch: (spendCurrencies: string, currency: string) =>
      t(
        `Рекламният акаунт се таксува в ${spendCurrencies}, а приходите се водят в ${currency}. Цените на резултат не се показват, за да не се сравняват различни валути.`,
        `The ad account is billed in ${spendCurrencies} while revenue is recorded in ${currency}. Cost per result is not shown, so different currencies are never compared.`,
      ),
    previous: t('← Предишен месец', '← Previous month'),
    next: t('Следващ месец →', 'Next month →'),
    empty: t('Няма разход и запитвания за този месец.', 'No spend and no enquiries for this month.'),
    notSetUp: t(
      'Отчетът още не е настроен за този профил.',
      'Reporting is not set up for this workspace yet.',
    ),
    viewReport: t('Месечен отчет', 'Monthly report'),
  }
}

export function monthName(month: Month, locale: 'bg' | 'en'): string {
  const [y, m] = month.split('-').map(Number)
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'bg-BG', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  )
}

export function formatDay(date: string, locale: 'bg' | 'en'): string {
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'bg-BG', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  )
}

export const money = (minor: number | null, currency: string, locale: 'bg' | 'en') =>
  minor === null ? '—' : formatMoney(minor, currency, locale === 'en' ? 'en-GB' : 'bg-BG')
