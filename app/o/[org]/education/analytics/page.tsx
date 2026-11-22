import Link from 'next/link'
import { BUTTON, INPUT, LABEL, MUTED, PANEL } from '@/components/followups/styles'
import { Empty, Figure, LINK, TABLE, TD, TH } from '@/components/newsletter/ui'
import { educationContext } from '@/lib/newsletter/access'
import { clinicReport } from '@/lib/newsletter/analytics'
import { TOPICS } from '@/lib/newsletter/content'
import { METRIC_DEFINITIONS, MIN_COHORT, dateRange, formatDay, showRate, type Rate } from '@/lib/newsletter/domain'
import { RESEND_LIMITS } from '@/lib/newsletter/provider'
import { listIssues } from '@/lib/newsletter/service'

export const dynamic = 'force-dynamic'

/** "+3" / "−2" / "същото" against the period before. Never a percentage of a tiny number. */
const change = (now: number, before: number, t: (bg: string, en: string) => string): string =>
  now === before ? t('както предишния период', 'same as the period before') : `${now > before ? '+' : '−'}${Math.abs(now - before)} ${t('спрямо предишния период', 'vs the period before')}`

/**
 * How the newsletter is doing: what was delivered, who clicked, how the list
 * is changing, and which issue did best - each number with what it counts.
 *
 * Newsletter figures only. Appointments and treatments are not on this page,
 * and nothing here says an e-mail caused one.
 */
export default async function AnalyticsPage({ params, searchParams }: { params: Promise<{ org: string }>; searchParams: Promise<{ days?: string; from?: string; to?: string; issue?: string; topic?: string }> }) {
  const { org } = await params
  const q = await searchParams
  const c = await educationContext(org)
  const { t, organization, db, settings } = c
  const locale = organization.locale
  const now = new Date().toISOString()
  const base = `/o/${organization.slug}/education`

  const range = dateRange(now, organization.timezone, q)
  const issues = await listIssues(db, organization.id)
  const r = await clinicReport(db, organization, range, { issueId: q.issue || undefined, topic: q.topic || undefined, clickTracking: !!settings?.click_tracking, locale })
  const m = r.totals
  const with_ = (rate: Rate | null) => (rate ? showRate(rate) : '—')
  const query = new URLSearchParams(Object.entries(q).filter(([, v]) => !!v) as [string, string][]).toString()
  const widest = Math.max(1, ...r.trend.map((w) => w.delivered))
  const SOURCES: Record<string, string> = {
    form: t('от формуляра на клиниката', "from the clinic's form"),
    staff: t('записани от екипа', 'recorded by the team'),
    import: t('пренесени', 'brought in'),
  }
  const overBounce = (m.bounceRate.pct ?? 0) >= RESEND_LIMITS.bouncePct
  const overComplaint = (m.complaintRate.pct ?? 0) >= RESEND_LIMITS.complaintPct

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Анализи', 'Analytics')}</h1>
        <p className={MUTED}>
          {t('Как се представят бюлетините и как се променя списъкът.', 'How the newsletters are doing and how the list is changing.')} {range.label[locale]} · {t('дни по часовото време на', 'days on the clock of')} {organization.timezone}
        </p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3">
        <label className={LABEL}>
          {t('Период', 'Period')}
          <select name="days" defaultValue={q.from && q.to ? '' : q.days ?? '30'} className={INPUT}>
            <option value="7">{t('Последните 7 дни', 'Last 7 days')}</option>
            <option value="30">{t('Последните 30 дни', 'Last 30 days')}</option>
            <option value="90">{t('Последните 90 дни', 'Last 90 days')}</option>
            <option value="">{t('По избор (от – до)', 'Custom (from – to)')}</option>
          </select>
        </label>
        <label className={LABEL}>{t('От', 'From')}<input type="date" name="from" defaultValue={q.from ?? ''} className={INPUT} /></label>
        <label className={LABEL}>{t('До', 'To')}<input type="date" name="to" defaultValue={q.to ?? ''} className={INPUT} /></label>
        <label className={LABEL}>
          {t('Издание', 'Issue')}
          <select name="issue" defaultValue={q.issue ?? ''} className={INPUT}>
            <option value="">{t('Всички издания', 'All issues')}</option>
            {issues.filter((i) => i.status === 'sent').map((i) => <option key={i.id} value={i.id}>№{i.number} · {i.title}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          {t('Тема', 'Topic')}
          <select name="topic" defaultValue={q.topic ?? ''} className={INPUT}>
            <option value="">{t('Всички теми', 'All topics')}</option>
            {Object.entries(TOPICS).map(([key, label]) => <option key={key} value={key}>{label[locale]}</option>)}
          </select>
        </label>
        <button type="submit" className={BUTTON}>{t('Покажи', 'Show')}</button>
        {c.canWork ? <a href={`${base}/analytics/export?${query}`} className={BUTTON}>{t('Изтегли като CSV', 'Download as CSV')}</a> : null}
      </form>

      {m.intended === 0 ? (
        <Empty>
          {t(
            'В този период няма изпратени имейли, затова няма какво да се измери. Числата ще се появят след първото изпратено издание.',
            'No e-mail was sent in this period, so there is nothing to measure. Figures appear after the first issue is sent.',
          )}
        </Empty>
      ) : null}

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Figure label={t('Доставени имейли', 'E-mails delivered')} value={m.delivered} note={`${with_(m.deliveryRate)} ${t('от приетите от доставчика', 'of those the provider accepted')} · ${change(m.delivered, r.previous.delivered, t)}`} />
        <Figure
          label={t('Уникални хора, кликнали', 'Unique people who clicked')}
          value={m.clickers === null ? '—' : m.clickers}
          note={m.clickRate ? `CTR ${with_(m.clickRate)} ${t('от доставените', 'of delivered')}` : t('Проследяването на кликвания е изключено', 'Click tracking is switched off')}
        />
        <Figure label={t('Нови абонати', 'New subscribers')} value={r.growth.added} note={change(r.growth.added, r.previousGrowth.added, t)} />
        <Figure label={t('Отписани', 'Unsubscribes')} value={r.growth.unsubscribed} note={`${with_(m.unsubscribeRate)} ${t('от доставените', 'of delivered')}`} />
        <Figure label={t('Абонати с разрешение сега', 'Subscribers with a permission now')} value={r.subscribedNow} note={`${t('нетна промяна за периода', 'net change in the period')}: ${r.growth.net > 0 ? '+' : ''}${r.growth.net}`} />
        <Figure label={t('Изпратени издания', 'Issues sent')} value={r.issuesSent} note={`${r.issuesScheduled} ${t('насрочени напред', 'scheduled ahead')}`} />
        <Figure label={t('Върнати', 'Bounced')} value={m.bounced} note={`${with_(m.bounceRate)} ${t('от приетите', 'of accepted')}`} />
        <Figure label={t('Оплаквания за спам', 'Spam complaints')} value={m.complained} note={`${with_(m.complaintRate)} ${t('от доставените', 'of delivered')}`} />
      </dl>

      {r.best ? (
        <div className={PANEL}>
          <h2 className="text-sm font-medium">{t('Най-добре представило се издание', 'The issue that did best')}</h2>
          <p className="mt-1 text-sm">
            <Link href={`${base}/newsletters/${r.best.issue.id}`} className={LINK}>№{r.best.issue.number} · {r.best.issue.title}</Link>{' '}
            — {r.clickTracking ? `CTR ${with_(r.best.totals.clickRate)}` : `${t('доставени', 'delivered')} ${with_(r.best.totals.deliveryRate)}`}
          </p>
          <p className="mt-1 text-xs text-[var(--color-muted)]">
            {r.clickTracking
              ? t(`По дял уникални кликнали, само сред издания с поне ${MIN_COHORT} доставени.`, `By share of unique people who clicked, among issues with at least ${MIN_COHORT} delivered.`)
              : t(`По дял доставени, защото проследяването на кликвания е изключено. Само сред издания с поне ${MIN_COHORT} доставени.`, `By share delivered, because click tracking is off. Among issues with at least ${MIN_COHORT} delivered.`)}
          </p>
        </div>
      ) : m.intended > 0 ? (
        <p className="text-xs text-[var(--color-muted)]">
          {t(`Още няма издание с поне ${MIN_COHORT} доставени имейла, затова не посочваме „най-добро“.`, `No issue has at least ${MIN_COHORT} delivered e-mails yet, so no “best” is named.`)}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t('Сравнение на изданията', 'Issue comparison')}</h2>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className={`${TABLE} min-w-[60rem]`}>
            <thead>
              <tr>
                <th className={TH}>{t('Издание', 'Issue')}</th>
                <th className={TH}>{t('Адресирани', 'Intended')}</th>
                <th className={TH}>{t('Изключени', 'Excluded')}</th>
                <th className={TH}>{t('Приети', 'Accepted')}</th>
                <th className={TH}>{t('Доставени', 'Delivered')}</th>
                <th className={TH}>{t('Кликнали', 'Clicked')}</th>
                <th className={TH}>{t('Отписани', 'Unsubscribes')}</th>
                <th className={TH}>{t('Върнати / оплаквания / неуспешни', 'Bounced / complaints / failed')}</th>
              </tr>
            </thead>
            <tbody>
              {r.issues.map((row) => (
                <tr key={row.issue.id}>
                  <td className={TD}>
                    <Link href={`${base}/newsletters/${row.issue.id}`} className={LINK}>№{row.issue.number} · {row.issue.title}</Link>
                    <p className="text-xs text-[var(--color-muted)]">{row.issue.sent_at ? formatDay(row.issue.sent_at, organization.timezone, locale) : '—'} · v{row.issue.version}</p>
                  </td>
                  <td className={`${TD} tabular-nums`}>{row.totals.intended}</td>
                  <td className={`${TD} tabular-nums`}>{row.excluded}</td>
                  <td className={`${TD} tabular-nums`}>{row.totals.accepted}</td>
                  <td className={`${TD} tabular-nums`}>{with_(row.totals.deliveryRate)}</td>
                  <td className={`${TD} tabular-nums`}>{with_(row.totals.clickRate)}</td>
                  <td className={`${TD} tabular-nums`}>{with_(row.totals.unsubscribeRate)}</td>
                  <td className={`${TD} tabular-nums`}>{row.totals.bounced} / {row.totals.complained} / {row.totals.failed}</td>
                </tr>
              ))}
              {r.issues.length === 0 ? <tr><td className={TD} colSpan={8}>{t('Няма изпратени издания в този период.', 'No issue was sent in this period.')}</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className={PANEL}>
          <h2 className="text-sm font-medium">{t('Доставени по седмици', 'Delivered by week')}</h2>
          <div className="mt-3 overflow-x-auto">
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>{t('Седмица от', 'Week of')}</th>
                <th className={TH}>{t('Доставени', 'Delivered')}</th>
                <th className={TH}>{t('Кликнали', 'Clicked')}</th>
                <th className={TH}>{t('Отписани', 'Unsubscribes')}</th>
              </tr>
            </thead>
            <tbody>
              {r.trend.map((w) => (
                <tr key={w.week}>
                  <td className={TD}>{w.week}</td>
                  <td className={TD}>
                    <span className="tabular-nums">{w.delivered}</span>
                    <span aria-hidden="true" className="ml-2 inline-block h-2 rounded-sm bg-[var(--color-accent)] align-middle" style={{ width: `${Math.round((w.delivered / widest) * 100)}px` }} />
                  </td>
                  <td className={`${TD} tabular-nums`}>{r.clickTracking ? w.clickers : '—'}</td>
                  <td className={`${TD} tabular-nums`}>{w.unsubscribed}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>

        <div className={PANEL}>
          <h2 className="text-sm font-medium">{t('Как се променя списъкът', 'How the list is changing')}</h2>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-xs text-[var(--color-muted)]">{t('Нови, поискали бюлетина', 'New, who asked for the newsletter')}</dt>
              <dd className="tabular-nums">+{r.growth.added}</dd>
              <dd className="text-xs text-[var(--color-muted)]">
                {Object.entries(r.growth.bySource).map(([source, count]) => `${count} ${SOURCES[source] ?? source}`).join(' · ') || '—'}
              </dd>
            </div>
            <div><dt className="text-xs text-[var(--color-muted)]">{t('Отписали се', 'Unsubscribed')}</dt><dd className="tabular-nums">−{r.growth.unsubscribed}</dd></div>
            <div><dt className="text-xs text-[var(--color-muted)]">{t('Спрени заради невалиден адрес', 'Stopped for a bounced address')}</dt><dd className="tabular-nums">−{r.growth.bounced}</dd></div>
            <div><dt className="text-xs text-[var(--color-muted)]">{t('Спрени заради оплакване', 'Stopped for a complaint')}</dt><dd className="tabular-nums">−{r.growth.complained}</dd></div>
            <div><dt className="text-xs text-[var(--color-muted)]">{t('Нетна промяна', 'Net change')}</dt><dd className="font-medium tabular-nums">{r.growth.net > 0 ? '+' : ''}{r.growth.net}</dd></div>
            <div><dt className="text-xs text-[var(--color-muted)]">{t('Без разрешение — чакат преглед', 'No permission — waiting for review')}</dt><dd className="tabular-nums">{r.reviewNow}</dd></div>
          </dl>
          <p className="mt-3 text-xs text-[var(--color-muted)]">
            {t('Хората „за преглед“ не са абонати и не се броят като нови: запитване не е абонамент.', 'People “to review” are not subscribers and are not counted as new: an enquiry is not a subscription.')}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t('По теми', 'By topic')}</h2>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>{t('Тема', 'Topic')}</th>
                <th className={TH}>{t('Издания', 'Issues')}</th>
                <th className={TH}>{t('Доставени', 'Delivered')}</th>
                <th className={TH}>{t('Кликнали', 'Clicked')}</th>
                <th className={TH}>{t('Отписани', 'Unsubscribes')}</th>
              </tr>
            </thead>
            <tbody>
              {r.topics.map((topic) => (
                <tr key={topic.topic}>
                  <td className={TD}>{topic.label}</td>
                  <td className={`${TD} tabular-nums`}>{topic.issues}</td>
                  <td className={`${TD} tabular-nums`}>{topic.totals.delivered}</td>
                  <td className={`${TD} tabular-nums`}>{topic.comparable ? with_(topic.totals.clickRate) : t('твърде малко за сравнение', 'too few to compare')}</td>
                  <td className={`${TD} tabular-nums`}>{topic.comparable ? with_(topic.totals.unsubscribeRate) : t('твърде малко за сравнение', 'too few to compare')}</td>
                </tr>
              ))}
              {r.topics.length === 0 ? <tr><td className={TD} colSpan={5}>{t('Няма данни за този период.', 'No data for this period.')}</td></tr> : null}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[var(--color-muted)]">{t(`Дялове по тема се показват при поне ${MIN_COHORT} доставени имейла.`, `Rates by topic are shown from ${MIN_COHORT} delivered e-mails.`)}</p>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Здраве на доставянето', 'Deliverability health')}</h2>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-[var(--color-muted)]">{t('Върнати', 'Bounced')} · {t('допустимо под', 'allowed: under')} {RESEND_LIMITS.bouncePct}%</dt>
            <dd className="tabular-nums">{with_(m.bounceRate)} — {m.bounceRate.pct === null ? t('няма данни', 'no data') : overBounce ? t('над допустимото', 'over the limit') : t('в норма', 'within the limit')}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--color-muted)]">{t('Оплаквания за спам', 'Spam complaints')} · {t('допустимо под', 'allowed: under')} {RESEND_LIMITS.complaintPct}%</dt>
            <dd className="tabular-nums">{with_(m.complaintRate)} — {m.complaintRate.pct === null ? t('няма данни', 'no data') : overComplaint ? t('над допустимото', 'over the limit') : t('в норма', 'within the limit')}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-[var(--color-muted)]">
          {t(
            'Това са границите на пощенския доставчик. Той ги следи общо за всички клиники, а над тях може да спре изпращането без предупреждение. При малък брой писма едно оплакване вече е над границата — затова списъкът трябва да съдържа само хора, които сами са поискали бюлетина.',
            'These are the mail provider’s limits. It counts them across every clinic together, and above them it may stop sending without warning. With few messages a single complaint is already over the limit — which is why the list must hold only people who asked for the newsletter themselves.',
          )}
        </p>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Отваряния — второстепенен и ненадежден показател', 'Opens — a secondary and unreliable figure')}</h2>
        <p className="mt-1 text-sm tabular-nums">{m.openers} {t('души с поне едно отчетено отваряне', 'people with at least one recorded open')}</p>
        <p className="mt-1 text-xs text-[var(--color-muted)]">{METRIC_DEFINITIONS.find((d) => d.key === 'openers')!.text[locale]}</p>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Какво означава всяко число', 'What each number means')}</h2>
        <dl className="mt-3 flex flex-col gap-2">
          {METRIC_DEFINITIONS.filter((d) => d.key !== 'openers').map((d) => (
            <div key={d.key}>
              <dt className="text-sm font-medium">{d.label[locale]}</dt>
              <dd className="text-xs text-[var(--color-muted)]">{d.text[locale]}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-[var(--color-muted)]">
          {t(
            'Тук са само числата за бюлетина. Записани часове и започнати лечения не са показани и не се приписват на имейлите: че нещо се е случило след писмо, не значи, че се е случило заради него.',
            'Only newsletter figures are here. Appointments and treatments are not shown and are not credited to e-mails: something happening after a message does not mean it happened because of it.',
          )}
        </p>
      </div>
    </section>
  )
}
