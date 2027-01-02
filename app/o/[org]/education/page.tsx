import Link from 'next/link'
import { ActionForm } from '@/components/followups/ActionForm'
import { BUTTON, MUTED, PANEL, PRIMARY } from '@/components/followups/styles'
import { CheckTag, Empty, Fact, Figure, IssueTag, LINK, Tag } from '@/components/newsletter/ui'
import { educationContext } from '@/lib/newsletter/access'
import { topicLabel } from '@/lib/newsletter/content'
import { BLOCKER_LABELS, REASON_LABELS, checkLabel, checkState, formatWhen, issueActions, sendBlockers, showRate, totals, type DeliveryRow, type IssueRow } from '@/lib/newsletter/domain'
import { plannedSendAt, project, takenSlots, tally } from '@/lib/newsletter/dispatch'
import { newsletterProvider, newsletterSendingEnabledInEnv } from '@/lib/newsletter/provider'
import { globalPaused, listIssues, listSubscribers } from '@/lib/newsletter/service'
import { pauseIssueAction, scheduleIssueAction } from './actions'
import { CheckControls } from './CheckControls'

export const dynamic = 'force-dynamic'

/** The issue a clinic should be looking at: the one going out next, else the one waiting on a person. */
function nextIssue(issues: IssueRow[]): IssueRow | null {
  const order = ['sending', 'scheduled', 'paused', 'approved', 'needs_approval', 'draft', 'disapproved'] as const
  for (const status of order) {
    const found = issues.filter((i) => i.status === status).sort((a, b) => (a.send_at ?? '9').localeCompare(b.send_at ?? '9') || a.number - b.number)[0]
    if (found) return found
  }
  return null
}

/**
 * Everything about the next e-mail on one screen: what it is, when it goes,
 * from whom, to how many and why not to the others, and what state it is in.
 */
export default async function EducationOverviewPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const c = await educationContext(org)
  const { t, organization, settings, db } = c
  const locale = organization.locale
  const now = new Date().toISOString()
  const base = `/o/${organization.slug}/education`

  const [issues, subscribers, paused] = await Promise.all([listIssues(db, organization.id), listSubscribers(db, organization.id), globalPaused(db)])
  const issue = nextIssue(issues)
  const lastSent = issues.filter((i) => i.status === 'sent').sort((a, b) => (b.sent_at ?? '').localeCompare(a.sent_at ?? ''))[0] ?? null
  const lastRows = lastSent
    ? (((await db.from('newsletter_deliveries').select('*').eq('organization_id', organization.id).eq('issue_id', lastSent.id)).data ?? []) as DeliveryRow[])
    : []
  const last = totals(lastRows, { clickTracking: !!settings?.click_tracking })

  const subscribed = subscribers.filter((s) => s.status === 'subscribed').length
  const review = subscribers.filter((s) => s.status === 'review_required').length

  const sendAt = issue ? plannedSendAt(issue, settings, organization, now, takenSlots(issues, issue.id)) : null
  const audience = issue && sendAt ? tally(await project(db, organization.id, issue, sendAt)) : null
  const blockers = issue ? sendBlockers({ issue, settings, globalPaused: paused, envOn: newsletterSendingEnabledInEnv(), providerReady: !!newsletterProvider() }) : []
  const can = issue ? issueActions(issue) : null
  const unchecked = issue ? checkState(issue) === 'unchecked' : false
  const hidden: Record<string, string | number> = issue ? { org, issue_id: issue.id, version: issue.version } : { org }
  // The banner above every screen already says why nothing is being sent. Here: only what is about this issue.
  const own = blockers.filter((b) => b === 'not_scheduled')
  const canSend = blockers.length === 0
  // The whole answer in one sentence, for someone who reads nothing else.
  const summary = !issue || !sendAt || !audience
    ? null
    : issue.status === 'scheduled'
      ? t(
          `${formatWhen(sendAt, organization.timezone, locale)}: „${issue.title}“ е насрочено до ${audience.eligible} души от ${settings?.sender_from ?? '—'}. ${unchecked ? 'Още никой не го е проверил: ако никой не го одобри или спре, ще бъде одобрено автоматично в този час.' : 'Одобрено е от човек.'}${canSend ? '' : ' Няма да тръгне, докато изпращането не бъде включено.'}`,
          `${formatWhen(sendAt, organization.timezone, locale)}: “${issue.title}” is scheduled to ${audience.eligible} people from ${settings?.sender_from ?? '—'}. ${unchecked ? 'Nobody has checked it yet: if nobody approves or stops it, it is approved automatically at that time.' : 'A person has approved it.'}${canSend ? '' : ' It will not go out until sending is switched on.'}`,
        )
      : issue.status === 'disapproved'
        ? t(`„${issue.title}“ е неодобрено и няма да бъде изпратено, докато някой не го върне.`, `“${issue.title}” is disapproved and will not be sent unless someone takes it up again.`)
      : issue.status === 'approved'
        ? t(`„${issue.title}“ е одобрено и чака да изберете дата. Нищо не е насрочено.`, `“${issue.title}” is approved and waiting for you to choose a date. Nothing is scheduled.`)
        : issue.status === 'paused'
          ? t(`„${issue.title}“ е на пауза. Нищо няма да бъде изпратено, докато не го продължите.`, `“${issue.title}” is paused. Nothing will be sent until you resume it.`)
          : issue.status === 'sending'
            ? t(`„${issue.title}“ се изпраща в момента.`, `“${issue.title}” is being sent now.`)
            : t(`Следващото издание, „${issue.title}“, няма дата. Нищо не е насрочено.`, `The next issue, “${issue.title}”, has no date. Nothing is scheduled.`)

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Вашият седмичен бюлетин', 'Your weekly newsletter')}</h1>
        <p className={MUTED}>{t('Всичко важно за следващия имейл — на един екран.', 'Everything that matters about the next e-mail, on one screen.')}</p>
        {summary ? <p className="mt-3 text-base">{summary}</p> : null}
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Figure label={t('Абонати с разрешение', 'Subscribers with a permission')} value={subscribed} note={<Link href={`${base}/subscribers?status=subscribed`} className={LINK}>{t('Виж списъка', 'See the list')}</Link>} />
        <Figure label={t('Без разрешение — за преглед', 'No permission — to review')} value={review} note={t('Не получават нищо', 'They receive nothing')} />
        <Figure
          label={t('Последно издание: доставени', 'Last issue: delivered')}
          value={lastSent ? showRate(last.deliveryRate) : '—'}
          note={lastSent ? t('доставени / приети от доставчика', 'delivered / accepted by the provider') : t('Още няма изпратено издание', 'No issue has been sent yet')}
        />
        <Figure label={t('Последно издание: неуспешни', 'Last issue: failed or bounced')} value={lastSent ? last.failed + last.bounced : '—'} note={lastSent ? <Link href={`${base}/activity?issue=${lastSent.id}`} className={LINK}>{t('Виж подробности', 'See details')}</Link> : undefined} />
      </dl>

      {!issue || !can ? (
        <Empty>
          {t(
            'Още няма подготвено издание за клиниката. Clear Advance подготвя изданията; щом някое е готово, ще се появи тук за преглед и одобрение.',
            'No issue has been prepared for the clinic yet. Clear Advance prepares the issues; when one is ready it appears here for you to read and approve.',
          )}
        </Empty>
      ) : (
        <div className={PANEL}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs text-[var(--color-muted)]">
                {issue.send_at ? t('Следващо изпращане', 'Next send') : t('Следващо издание', 'Next issue')} · {t('Издание', 'Issue')} №{issue.number} · {topicLabel(issue.topic, locale)}
              </p>
              <h2 className="mt-1 text-base font-medium">{issue.title}</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <IssueTag status={issue.status} locale={locale} />
              <CheckTag issue={issue} locale={locale} />
            </div>
          </div>

          <dl className="mt-4 grid gap-4 sm:grid-cols-2">
            <Fact label={t('Какво', 'What')}>
              {t('Тема на имейла', 'Subject')}: {issue.subject}
              <br />
              <span className="text-xs text-[var(--color-muted)]">
                {t('Версия', 'Version')} {issue.version}
                {` · ${checkLabel(issue)[locale]}`}
              </span>
            </Fact>
            <Fact label={t('Кога', 'When')}>
              {sendAt ? formatWhen(sendAt, organization.timezone, locale) : '—'}
              <br />
              <span className="text-xs text-[var(--color-muted)]">
                {issue.send_at ? t('Насрочено от клиниката', 'Scheduled by the clinic') : t('Следващият свободен обичаен час — още не е насрочено', 'The next free usual slot — not scheduled yet')}
              </span>
            </Fact>
            <Fact label={t('От кого', 'From')}>
              {settings?.sender_from ?? t('Няма зададен подател', 'No sender is set')}
              <br />
              <span className="text-xs text-[var(--color-muted)]">
                {settings?.sender_from ? (settings.sender_verified ? t('Домейнът е проверен', 'The domain is verified') : t('Домейнът още не е проверен', 'The domain is not verified yet')) : null}
                {settings?.sender_reply_to ? ` · ${t('отговори до', 'replies to')} ${settings.sender_reply_to}` : ''}
              </span>
            </Fact>
            <Fact label={t('До кого', 'To whom')}>
              {audience ? (
                <>
                  {t(`${audience.eligible} ще получат · ${audience.excluded} няма да получат`, `${audience.eligible} will receive it · ${audience.excluded} will not`)}{' '}
                  <Tag tone="quiet">{t('прогноза', 'estimate')}</Tag>
                  <br />
                  <span className="text-xs text-[var(--color-muted)]">
                    {audience.byReason.slice(0, 3).map(([reason, n]) => `${n} — ${REASON_LABELS[reason][locale]}`).join(' · ') || t('Никой не е изключен', 'Nobody is excluded')}
                  </span>
                </>
              ) : (
                '—'
              )}
            </Fact>
          </dl>

          <p className="mt-3 text-xs text-[var(--color-muted)]">
            {t(
              'Броят получатели е прогноза. Проверката се прави отново за всеки човек непосредствено преди изпращане и резултатът се записва.',
              'The number of recipients is an estimate. Everyone is checked again immediately before sending, and the result is recorded.',
            )}
          </p>

          <div className="mt-4 flex flex-wrap items-start gap-3">
            <Link href={`${base}/newsletters/${issue.id}`} className={BUTTON}>{t('Прегледай имейла', 'Preview the e-mail')}</Link>
            <Link href={`${base}/newsletters/${issue.id}#recipients`} className={BUTTON}>{t('Кой ще получи?', 'Who receives it?')}</Link>
            {c.canApprove ? <CheckControls org={org} issue={issue} timeZone={organization.timezone} locale={locale} compact /> : null}
            {(issue.status === 'approved' || issue.status === 'draft' || issue.status === 'needs_approval') && c.canWork && sendAt ? (
              <ActionForm action={scheduleIssueAction} hidden={hidden} className="flex flex-wrap items-center gap-2">
                <button type="submit" className={PRIMARY}>{t('Насрочи за', 'Schedule for')} {formatWhen(sendAt, organization.timezone, locale)}</button>
              </ActionForm>
            ) : null}
            {can.pause && c.canWork ? (
              <ActionForm action={pauseIssueAction} hidden={hidden}>
                <button type="submit" className={BUTTON}>{t('Спри на пауза', 'Pause')}</button>
              </ActionForm>
            ) : null}
          </div>

          {own.length ? (
            <div className="mt-4 border-t border-[var(--color-line)] pt-3">
              <p className="text-xs font-medium">{t('Какво още се чака за това издание', 'What this issue is still waiting for')}</p>
              <ul className="mt-1 list-disc pl-5 text-xs text-[var(--color-muted)]">
                {own.map((b) => (
                  <li key={b}>{BLOCKER_LABELS[b][locale]}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Кой получава бюлетина', 'Who receives the newsletter')}</h2>
        <p className={`mt-1 ${MUTED}`}>
          {t(
            'Само хора със записано разрешение за бюлетина на тази клиника. Попълнен въпросник не е разрешение, а статусът на лечението — загубен, записан, в лечение, приключил — нито дава, нито отнема място в списъка.',
            "Only people with a recorded permission for this clinic's newsletter. A completed questionnaire is not a permission, and a treatment status — lost, booked, in treatment, finished — neither gives nor takes away a place on the list.",
          )}
        </p>
        <p className="mt-2 text-sm">
          <Link href={`${base}/subscribers`} className={LINK}>{t('Виж списъка с причините', 'See the list, with reasons')}</Link>
        </p>
      </div>
    </section>
  )
}
