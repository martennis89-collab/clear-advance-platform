import Link from 'next/link'
import { BUTTON, INPUT, LABEL, MUTED } from '@/components/followups/styles'
import { DELIVERY_STATES, Empty, LINK, TABLE, TD, TH, Tag } from '@/components/newsletter/ui'
import { educationContext } from '@/lib/newsletter/access'
import { formatWhen, type DeliveryRow } from '@/lib/newsletter/domain'
import { listIssues } from '@/lib/newsletter/service'

export const dynamic = 'force-dynamic'

/**
 * Every e-mail the clinic's newsletter has sent: to whom, which issue and
 * version, and what the mail provider reported became of it.
 */
export default async function ActivityPage({ params, searchParams }: { params: Promise<{ org: string }>; searchParams: Promise<{ issue?: string; state?: string }> }) {
  const { org } = await params
  const { issue: issueId = '', state = '' } = await searchParams
  const c = await educationContext(org)
  const { t, organization, db } = c
  const locale = organization.locale
  const base = `/o/${organization.slug}/education`

  const issues = (await listIssues(db, organization.id)).filter((i) => ['sent', 'sending', 'failed', 'paused'].includes(i.status))
  let query = db.from('newsletter_deliveries').select('*').eq('organization_id', organization.id)
  if (issueId) query = query.eq('issue_id', issueId)
  if (state && state in DELIVERY_STATES) query = query.eq('status', state)
  const { data } = await query.order('queued_at', { ascending: false }).limit(500)
  const rows = (data ?? []) as DeliveryRow[]
  const titleOf = new Map(issues.map((i) => [i.id, `№${i.number} · ${i.title}`]))

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Изпратени имейли', 'Email activity')}</h1>
        <p className={MUTED}>
          {t(
            '„Прието от доставчика“ означава, че пощенският доставчик е поел писмото. „Доставено“ се показва едва когато доставчикът потвърди, че пощата на получателя го е приела.',
            '“Accepted by the provider” means the mail provider took the message. “Delivered” is shown only once the provider confirms the recipient’s mail server took it.',
          )}
        </p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3">
        <label className={LABEL}>
          {t('Издание', 'Issue')}
          <select name="issue" defaultValue={issueId} className={INPUT}>
            <option value="">{t('Всички издания', 'All issues')}</option>
            {issues.map((i) => <option key={i.id} value={i.id}>{titleOf.get(i.id)}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          {t('Състояние', 'State')}
          <select name="state" defaultValue={state} className={INPUT}>
            <option value="">{t('Всички', 'All')}</option>
            {Object.entries(DELIVERY_STATES).map(([key, label]) => <option key={key} value={key}>{label[locale]}</option>)}
          </select>
        </label>
        <button type="submit" className={BUTTON}>{t('Покажи', 'Show')}</button>
        {c.canWork ? (
          <a href={`${base}/activity/export?issue=${encodeURIComponent(issueId)}`} className={BUTTON}>{t('Изтегли като CSV', 'Download as CSV')}</a>
        ) : null}
      </form>

      {rows.length === 0 ? (
        <Empty>{issues.length === 0 ? t('Още няма изпратено издание, затова няма и история.', 'No issue has been sent yet, so there is no history.') : t('Няма имейли, които отговарят на този избор.', 'No e-mail matches this choice.')}</Empty>
      ) : (
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className={`${TABLE} min-w-[48rem]`}>
            <thead>
              <tr>
                <th className={TH}>{t('Получател', 'Recipient')}</th>
                <th className={TH}>{t('Издание', 'Issue')}</th>
                <th className={TH}>{t('Изпратено', 'Sent')}</th>
                <th className={TH}>{t('Състояние', 'State')}</th>
                <th className={TH}>{t('Кога е потвърдено', 'Confirmed at')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => {
                const s = DELIVERY_STATES[d.status]
                const confirmed = d.complained_at ?? d.bounced_at ?? d.delivered_at
                return (
                  <tr key={d.id}>
                    <td className={TD}><Link href={`${base}/activity/${d.id}`} className={LINK}>{d.to_address ?? t('изтрит абонат', 'erased subscriber')}</Link></td>
                    <td className={TD}>{titleOf.get(d.issue_id) ?? d.subject} <span className="text-xs text-[var(--color-muted)]">v{d.issue_version}</span></td>
                    <td className={TD}>{d.accepted_at ? formatWhen(d.accepted_at, organization.timezone, locale) : '—'}</td>
                    <td className={TD}>
                      <Tag tone={s.tone}>{s[locale]}</Tag>
                      {d.unsubscribed_at ? <p className="mt-1 text-xs text-[var(--color-muted)]">{t('Отписал се е след това издание', 'Unsubscribed after this issue')}</p> : null}
                    </td>
                    <td className={TD}>{confirmed ? formatWhen(confirmed, organization.timezone, locale) : t('още няма потвърждение', 'no confirmation yet')}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {rows.length === 500 ? <p className="text-xs text-[var(--color-muted)]">{t('Показани са последните 500. Изберете издание за пълния му списък.', 'The latest 500 are shown. Choose an issue for its full list.')}</p> : null}
    </section>
  )
}
