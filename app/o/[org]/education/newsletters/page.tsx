import Link from 'next/link'
import { MUTED } from '@/components/followups/styles'
import { CheckTag, Empty, IssueTag, LINK, TABLE, TD, TH } from '@/components/newsletter/ui'
import { educationContext } from '@/lib/newsletter/access'
import { topicLabel } from '@/lib/newsletter/content'
import { formatWhen, type IssueRow } from '@/lib/newsletter/domain'
import { plannedSendAt } from '@/lib/newsletter/dispatch'
import { listIssues } from '@/lib/newsletter/service'

export const dynamic = 'force-dynamic'

/** What goes out, when and under whose name: the issues still ahead, then the ones already sent. */
export default async function NewslettersPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const c = await educationContext(org)
  const { t, organization, db, settings } = c
  const locale = organization.locale
  const now = new Date().toISOString()
  const base = `/o/${organization.slug}/education/newsletters`
  const issues = await listIssues(db, organization.id)

  const ahead = issues
    .filter((i) => !['sent', 'failed', 'cancelled', 'disapproved'].includes(i.status))
    .sort((a, b) => (a.send_at ?? '9').localeCompare(b.send_at ?? '9') || a.number - b.number)
  const past = issues.filter((i) => i.status === 'sent' || i.status === 'failed').sort((a, b) => (b.sent_at ?? '').localeCompare(a.sent_at ?? ''))
  const cancelled = issues.filter((i) => i.status === 'cancelled')
  const disapproved = issues.filter((i) => i.status === 'disapproved')

  const when = (i: IssueRow) =>
    i.send_at ? formatWhen(i.send_at, organization.timezone, locale) : t('Без дата', 'No date yet')
  const table = (rows: IssueRow[], time: (i: IssueRow) => string) => (
    <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
      <table className={TABLE}>
        <thead>
          <tr>
            <th className={TH}>№</th>
            <th className={TH}>{t('Издание', 'Issue')}</th>
            <th className={TH}>{t('Състояние', 'Status')}</th>
            <th className={TH}>{t('Кога', 'When')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <tr key={i.id}>
              <td className={`${TD} tabular-nums`}>{i.number}</td>
              <td className={TD}>
                <Link href={`${base}/${i.id}`} className={LINK}>{i.title}</Link>
                <p className="text-xs text-[var(--color-muted)]">
                  {topicLabel(i.topic, locale)} · {t('версия', 'version')} {i.version}
                </p>
              </td>
              <td className={TD}>
                <div className="flex flex-col items-start gap-1">
                  <IssueTag status={i.status} locale={locale} />
                  <CheckTag issue={i} locale={locale} />
                </div>
              </td>
              <td className={TD}>{time(i)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Бюлетини', 'Newsletters')}</h1>
        <p className={MUTED}>
          {t(
            'Какво, кога и от чие име ще бъде изпратено. Статиите се подготвят от Clear Advance; всяко издание получава своя час и клиниката може да го одобри или да не го одобри. Издание, което никой не е проверил до часа си, се одобрява автоматично и се изпраща.',
            'What will be sent, when and under whose name. Clear Advance prepares the articles; each issue is given its time and the clinic can approve or disapprove it. An issue nobody has checked by its time is approved automatically and sent.',
          )}
        </p>
        <p className="mt-1 text-xs text-[var(--color-muted)]">
          {t('Обичаен час', 'Usual slot')}: {formatWhen(plannedSendAt({ send_at: null }, settings, organization, now), organization.timezone, locale)}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t('Предстоящи', 'Coming up')}</h2>
        {ahead.length ? table(ahead, when) : <Empty>{t('Няма предстоящи издания. Clear Advance ще добави следващото.', 'Nothing is coming up. Clear Advance will add the next issue.')}</Empty>}
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t('Изпратени', 'Sent')}</h2>
        {past.length ? (
          table(past, (i) => (i.sent_at ? formatWhen(i.sent_at, organization.timezone, locale) : '—'))
        ) : (
          <Empty>{t('Още няма изпратено издание.', 'No issue has been sent yet.')}</Empty>
        )}
      </div>

      {disapproved.length ? (
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">{t('Неодобрени — няма да бъдат изпратени', 'Disapproved — will not be sent')}</h2>
          {table(disapproved, () => '—')}
        </div>
      ) : null}

      {cancelled.length ? (
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">{t('Отменени', 'Cancelled')}</h2>
          {table(cancelled, () => '—')}
        </div>
      ) : null}
    </section>
  )
}
