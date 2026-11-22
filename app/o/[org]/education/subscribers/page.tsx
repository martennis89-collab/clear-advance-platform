import Link from 'next/link'
import { ActionForm } from '@/components/followups/ActionForm'
import { BUTTON, INPUT, LABEL, MUTED, PANEL, PRIMARY } from '@/components/followups/styles'
import { Empty, LINK, SubscriberTag, TABLE, TD, TH } from '@/components/newsletter/ui'
import { educationContext } from '@/lib/newsletter/access'
import { REASON_LABELS, STATUS_LABELS, decide, formatDay, type DeliveryRow, type IssueRow, type SubscriberStatus } from '@/lib/newsletter/domain'
import { plannedSendAt } from '@/lib/newsletter/dispatch'
import { listIssues, listSubscribers } from '@/lib/newsletter/service'
import { addSubscriberAction, importForReviewAction } from '../actions'

export const dynamic = 'force-dynamic'

const FILTERS: (SubscriberStatus | 'all' | 'stopped')[] = ['all', 'subscribed', 'review_required', 'unsubscribed', 'bounced', 'stopped']

/**
 * The clinic's own list: who is on it, where each person stands, and why they
 * will or will not receive the next issue.
 */
export default async function SubscribersPage({ params, searchParams }: { params: Promise<{ org: string }>; searchParams: Promise<{ status?: string; q?: string }> }) {
  const { org } = await params
  const { status = 'all', q = '' } = await searchParams
  const c = await educationContext(org)
  const { t, organization, db, settings } = c
  const locale = organization.locale
  const now = new Date().toISOString()
  const base = `/o/${organization.slug}/education/subscribers`

  const [all, issues] = await Promise.all([listSubscribers(db, organization.id), listIssues(db, organization.id)])
  const next: IssueRow | null = issues.filter((i) => i.status === 'scheduled').sort((a, b) => (a.send_at ?? '').localeCompare(b.send_at ?? ''))[0] ?? null
  const sendAt = plannedSendAt(next ?? { send_at: null }, settings, organization, now)
  const { data: lastRows } = await db.from('newsletter_deliveries').select('*').eq('organization_id', organization.id).order('queued_at', { ascending: false }).limit(2000)
  const lastSend = new Map<string, string>()
  for (const d of (lastRows ?? []) as DeliveryRow[]) if (!lastSend.has(d.email_hash)) lastSend.set(d.email_hash, d.queued_at)

  const count = (key: (typeof FILTERS)[number]) =>
    key === 'all' ? all.length : key === 'stopped' ? all.filter((s) => s.status === 'suppressed' || s.status === 'complained').length : all.filter((s) => s.status === key).length
  const needle = q.trim().toLowerCase()
  const shown = all
    .filter((s) => (status === 'all' ? true : status === 'stopped' ? s.status === 'suppressed' || s.status === 'complained' : s.status === status))
    .filter((s) => !needle || s.email_normalized.includes(needle) || (s.first_name ?? '').toLowerCase().includes(needle))
    .slice(0, 500)

  const label = (key: (typeof FILTERS)[number]) =>
    key === 'all' ? t('Всички', 'All') : key === 'stopped' ? t('Спрени', 'Stopped') : STATUS_LABELS[key][locale]

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Абонати', 'Subscribers')}</h1>
        <p className={MUTED}>
          {t(
            'Списъкът е само на тази клиника. Човек получава бюлетина, защото има записано разрешение — не защото е попълнил въпросник и не заради статуса на лечението си.',
            "This list belongs to this clinic alone. A person receives the newsletter because a permission is on file — not because they filled in a questionnaire, and not because of their treatment status.",
          )}
        </p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3">
        <div role="group" aria-label={t('Филтър', 'Filter')} className="flex flex-wrap gap-2">
          {FILTERS.map((key) => (
            <Link
              key={key}
              href={`${base}?status=${key}${needle ? `&q=${encodeURIComponent(needle)}` : ''}`}
              aria-current={status === key ? 'true' : undefined}
              className={`rounded border px-2 py-1 text-xs ${status === key ? 'border-[var(--color-accent)] font-medium' : 'border-[var(--color-line)]'}`}
            >
              {label(key)} · {count(key)}
            </Link>
          ))}
        </div>
        <input type="hidden" name="status" value={status} />
        <label className={LABEL}>
          {t('Търсене по имейл или име', 'Search by e-mail or name')}
          <input type="search" name="q" defaultValue={q} className={INPUT} />
        </label>
        <button type="submit" className={BUTTON}>{t('Търси', 'Search')}</button>
      </form>

      {shown.length === 0 ? (
        <Empty>
          {all.length === 0
            ? t('В списъка още няма никого. Добавете човек, който е поискал бюлетина, или пренесете запитванията за преглед.', 'Nobody is on the list yet. Add someone who asked for the newsletter, or bring the existing enquiries in for review.')
            : t('Няма абонати, които отговарят на това търсене.', 'No subscriber matches this search.')}
        </Empty>
      ) : (
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className={`${TABLE} min-w-[52rem]`}>
            <thead>
              <tr>
                <th className={TH}>{t('Абонат', 'Subscriber')}</th>
                <th className={TH}>{t('Състояние', 'Status')}</th>
                <th className={TH}>{t('Следващо издание', 'Next issue')}</th>
                <th className={TH}>{t('Откъде е разрешението', 'Where the permission comes from')}</th>
                <th className={TH}>{t('Последен имейл', 'Last e-mail')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => {
                const d = decide(s, { locale: next?.locale ?? 'bg', send_at: sendAt }, false)
                return (
                  <tr key={s.id}>
                    <td className={TD}>
                      <Link href={`${base}/${s.id}`} className={LINK}>{s.email_normalized}</Link>
                      {s.first_name ? <p className="text-xs text-[var(--color-muted)]">{s.first_name}</p> : null}
                    </td>
                    <td className={TD}><SubscriberTag status={s.status} locale={locale} /></td>
                    <td className={TD}>
                      {d.eligible ? t('Ще получи', 'Will receive it') : t('Няма да получи', 'Will not receive it')}
                      <p className="text-xs text-[var(--color-muted)]">{REASON_LABELS[d.reason][locale]}</p>
                    </td>
                    <td className={TD}>
                      <span className="text-xs">{s.permission_evidence && s.permission !== 'review_required' ? s.permission_evidence.slice(0, 90) : '—'}</span>
                      {s.permission_at ? <p className="text-xs text-[var(--color-muted)]">{formatDay(s.permission_at, organization.timezone, locale)}</p> : null}
                    </td>
                    <td className={TD}>{lastSend.has(s.email_hash) ? formatDay(lastSend.get(s.email_hash)!, organization.timezone, locale) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {shown.length === 500 ? <p className="text-xs text-[var(--color-muted)]">{t('Показани са първите 500. Стеснете търсенето.', 'The first 500 are shown. Narrow the search.')}</p> : null}

      {c.canWork ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className={PANEL}>
            <h2 className="text-sm font-medium">{t('Добави абонат', 'Add a subscriber')}</h2>
            <ActionForm action={addSubscriberAction} hidden={{ org }} className="mt-3 flex flex-col gap-3">
              <label className={LABEL}>
                {t('Имейл', 'E-mail')}
                <input type="email" name="email" required maxLength={254} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Име (по желание)', 'First name (optional)')}
                <input type="text" name="first_name" maxLength={80} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Какво е известно за разрешението', 'What is known about the permission')}
                <select name="permission" defaultValue="opt_in" className={INPUT}>
                  <option value="opt_in">{t('Човекът сам е поискал бюлетина', 'The person asked for the newsletter')}</option>
                  <option value="legal_basis_documented">{t('Друго основание (записва се, но не получава бюлетина)', 'Another basis (kept on file, does not receive the newsletter)')}</option>
                  <option value="review_required">{t('Няма разрешение — само за преглед', 'No permission — for review only')}</option>
                </select>
              </label>
              <label className={LABEL}>
                {t('Доказателство: кога, как и срещу какъв текст се е съгласил', 'Evidence: when, how and against what wording they agreed')}
                <textarea name="evidence" rows={3} maxLength={1000} className={INPUT} />
              </label>
              <button type="submit" className={`${PRIMARY} w-fit`}>{t('Добави', 'Add')}</button>
            </ActionForm>
          </div>
          <div className={PANEL}>
            <h2 className="text-sm font-medium">{t('Пренеси запитванията за преглед', 'Bring existing enquiries in for review')}</h2>
            <p className={`mt-1 ${MUTED}`}>
              {t(
                'Добавя хората от запитванията на клиниката като „без разрешение — за преглед“. Никой не става абонат и никой не получава нищо: отметката „маркетинг“ при запитване е за рекламни бисквитки, а не за бюлетин.',
                "Adds the people from the clinic's enquiries as “no permission — to review”. Nobody becomes a subscriber and nobody receives anything: the “marketing” tick on an enquiry is about advertising cookies, not a newsletter.",
              )}
            </p>
            <ActionForm action={importForReviewAction} hidden={{ org }} className="mt-3">
              <button type="submit" className={BUTTON}>{t('Пренеси за преглед', 'Bring in for review')}</button>
            </ActionForm>
          </div>
        </div>
      ) : null}
    </section>
  )
}
