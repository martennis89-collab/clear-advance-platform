import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/followups/ActionForm'
import { BUTTON, INPUT, LABEL, MUTED, PANEL, PRIMARY } from '@/components/followups/styles'
import { Fact, IssueTag, LINK, TABLE, TD, TH, Tag } from '@/components/newsletter/ui'
import { utcIsoToZonedLocalInput } from '@/lib/datetime'
import { educationContext } from '@/lib/newsletter/access'
import { topicLabel } from '@/lib/newsletter/content'
import { BLOCKER_LABELS, REASON_LABELS, formatWhen, issueActions, sendBlockers, showRate, totals, type DeliveryRow, type IssueRow, type Reason } from '@/lib/newsletter/domain'
import { dressingFor, plannedSendAt, project, takenSlots, tally, valuesFor } from '@/lib/newsletter/dispatch'
import { newsletterProvider, newsletterSendingEnabledInEnv } from '@/lib/newsletter/provider'
import { SAMPLE_VALUES, TAGS, renderIssue } from '@/lib/newsletter/render'
import { getOrg, globalPaused, listIssues } from '@/lib/newsletter/service'
import {
  approveIssueAction,
  cancelIssueAction,
  pauseIssueAction,
  reopenIssueAction,
  resumeIssueAction,
  saveIssueTextAction,
  scheduleIssueAction,
  submitIssueAction,
} from '../../actions'

export const dynamic = 'force-dynamic'

/**
 * One issue: exactly what will be sent, to whom and why, and the few things a
 * person can do to it in its current state.
 */
export default async function IssuePage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org, id } = await params
  const c = await educationContext(org)
  const { t, organization, db, settings } = c
  const locale = organization.locale
  const now = new Date().toISOString()
  const base = `/o/${organization.slug}/education`

  const { data } = await db.from('newsletter_issues').select('*').eq('organization_id', organization.id).eq('id', id).maybeSingle()
  const issue = data as IssueRow | null
  if (!issue) notFound()

  const info = await getOrg(db, organization.id)
  const sendAt = plannedSendAt(issue, settings, organization, now, takenSlots(await listIssues(db, organization.id), issue.id))
  const can = issueActions(issue.status)
  const sent = issue.status === 'sent' || issue.status === 'failed' || issue.status === 'sending'
  const blockers = sent ? [] : sendBlockers({ issue, settings, globalPaused: await globalPaused(db), envOn: newsletterSendingEnabledInEnv(), providerReady: !!newsletterProvider() })

  // Before sending: a live estimate. Afterwards: what was decided at that moment, as recorded.
  const projection = sent ? [] : await project(db, organization.id, issue, sendAt)
  const estimate = tally(projection)
  const { data: decisionRows } = sent
    ? await db.from('newsletter_recipient_decisions').select('*').eq('organization_id', organization.id).eq('issue_id', issue.id)
    : { data: [] }
  const decisions = (decisionRows ?? []) as { subscriber_id: string | null; email_hash: string; eligible: boolean; reason: Reason }[]
  const { data: deliveryRows } = sent ? await db.from('newsletter_deliveries').select('*').eq('organization_id', organization.id).eq('issue_id', issue.id) : { data: [] }
  const deliveries = (deliveryRows ?? []) as DeliveryRow[]
  const figures = totals(deliveries, { clickTracking: !!settings?.click_tracking })
  const addressOf = new Map(deliveries.map((d) => [d.email_hash, d.to_address]))

  const preview = renderIssue(
    issue,
    { ...valuesFor(info, settings, { first_name: SAMPLE_VALUES['patient.first_name'], unsubscribe_url: SAMPLE_VALUES['unsubscribe.url'] }) },
    dressingFor(info, settings, issue),
  )
  const hidden = { org, issue_id: issue.id, version: issue.version }
  const localDefault = utcIsoToZonedLocalInput(sendAt, organization.timezone) ?? ''

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href={`${base}/newsletters`} className="text-xs text-[var(--color-muted)] underline underline-offset-4">{t('Бюлетини', 'Newsletters')}</Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-lg font-medium tracking-tight">{issue.title}</h1>
          <IssueTag status={issue.status} locale={locale} />
        </div>
        <p className={MUTED}>
          {t('Издание', 'Issue')} №{issue.number} · {topicLabel(issue.topic, locale)} · {t('версия', 'version')} {issue.version}
        </p>
      </div>

      <div className={PANEL}>
        <dl className="grid gap-4 sm:grid-cols-2">
          <Fact label={t('Тема на имейла', 'Subject')}>{preview.subject}</Fact>
          <Fact label={t('Кога', 'When')}>
            {issue.sent_at ? formatWhen(issue.sent_at, organization.timezone, locale) : formatWhen(sendAt, organization.timezone, locale)}
            <br />
            <span className="text-xs text-[var(--color-muted)]">
              {issue.sent_at ? t('Изпратено', 'Sent') : issue.send_at ? t('Насрочено', 'Scheduled') : t('Следващият свободен обичаен час — още не е насрочено', 'The next free usual slot — not scheduled yet')}
            </span>
          </Fact>
          <Fact label={t('От кого', 'From')}>
            {String(issue.sent_snapshot?.from ?? settings?.sender_from ?? t('Няма зададен подател', 'No sender is set'))}
            {!sent && settings?.sender_from ? <span className="text-xs text-[var(--color-muted)]"> · {settings.sender_verified ? t('проверен', 'verified') : t('непроверен', 'not verified')}</span> : null}
          </Fact>
          <Fact label={t('Клиничен преглед', 'Clinical review')}>
            {issue.reviewed_by_name ? `${t('Прегледано от', 'Reviewed by')} ${issue.reviewed_by_name}` : <Tag tone="wait">{t('Още не е прегледано — не може да се одобри', 'Not reviewed yet — cannot be approved')}</Tag>}
          </Fact>
          <Fact label={t('Одобрение', 'Approval')}>
            {issue.approved_at && issue.approved_version === issue.version
              ? `${t('Одобрена версия', 'Approved version')} ${issue.approved_version} · ${formatWhen(issue.approved_at, organization.timezone, locale)} · ${issue.approval_kind === 'delegated' ? t('от Clear Advance по делегация на клиниката', 'by Clear Advance, delegated by the clinic') : t('от клиниката', 'by the clinic')}`
              : t('Тази версия не е одобрена', 'This version is not approved')}
          </Fact>
          <Fact label={t('До кого', 'To whom')}>
            {sent
              ? t(`${deliveries.length} адресирани · ${decisions.filter((d) => !d.eligible).length} изключени`, `${deliveries.length} addressed · ${decisions.filter((d) => !d.eligible).length} excluded`)
              : <>{t(`${estimate.eligible} ще получат · ${estimate.excluded} няма да получат`, `${estimate.eligible} will receive it · ${estimate.excluded} will not`)} <Tag tone="quiet">{t('прогноза', 'estimate')}</Tag></>}
          </Fact>
        </dl>

        {blockers.length ? (
          <div className="mt-4 border-t border-[var(--color-line)] pt-3">
            <p className="text-xs font-medium">{t('Какво още липсва, за да бъде изпратено', 'What still stands between this issue and being sent')}</p>
            <ul className="mt-1 list-disc pl-5 text-xs text-[var(--color-muted)]">
              {blockers.map((b) => <li key={b}>{BLOCKER_LABELS[b][locale]}</li>)}
            </ul>
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap items-start gap-4 border-t border-[var(--color-line)] pt-4">
          {issue.status === 'draft' && c.canWork && !c.canApprove ? (
            <ActionForm action={submitIssueAction} hidden={hidden}>
              <button type="submit" className={PRIMARY}>{t('Изпрати за одобрение', 'Send for approval')}</button>
            </ActionForm>
          ) : null}
          {can.approve && c.canApprove ? (
            issue.reviewed_by_name ? (
              <ActionForm action={approveIssueAction} hidden={hidden} className="flex max-w-md flex-col gap-2">
                <p className="text-xs text-[var(--color-muted)]">
                  {t(
                    `Одобрявате точно версия ${issue.version}, от името на ${organization.name}. При всяка промяна на текста одобрението отпада.`,
                    `You approve exactly version ${issue.version}, on behalf of ${organization.name}. Any change to the wording removes the approval.`,
                  )}
                </p>
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" name="read" value="yes" required /> {t('Прочетох прегледа по-долу', 'I have read the preview below')}
                </label>
                <button type="submit" className={`${PRIMARY} w-fit`}>{t('Одобри изданието', 'Approve the issue')}</button>
              </ActionForm>
            ) : null
          ) : null}
          {can.schedule && c.canWork ? (
            <ActionForm action={scheduleIssueAction} hidden={hidden} className="flex flex-wrap items-end gap-2">
              <label className={LABEL}>
                {t('Дата и час', 'Date and time')} ({organization.timezone})
                <input type="datetime-local" name="local" defaultValue={localDefault} required className={INPUT} />
              </label>
              <button type="submit" className={PRIMARY}>
                {issue.status === 'scheduled' ? t('Промени часа', 'Change the time') : t('Насрочи', 'Schedule')}
              </button>
              <p className="basis-full text-xs text-[var(--color-muted)]">
                {t(
                  `Ще бъде изпратено от ${settings?.sender_from ?? '—'} до около ${estimate.eligible} души. Окончателната проверка се прави в момента на изпращане.`,
                  `It will be sent from ${settings?.sender_from ?? '—'} to about ${estimate.eligible} people. The final check is made at the moment of sending.`,
                )}
              </p>
            </ActionForm>
          ) : null}
          {can.pause && c.canWork ? (
            <ActionForm action={pauseIssueAction} hidden={hidden}><button type="submit" className={BUTTON}>{t('Спри на пауза', 'Pause')}</button></ActionForm>
          ) : null}
          {can.resume && c.canWork ? (
            <ActionForm action={resumeIssueAction} hidden={hidden}><button type="submit" className={BUTTON}>{t('Продължи', 'Resume')}</button></ActionForm>
          ) : null}
          {can.cancel && c.canWork ? (
            <ActionForm action={cancelIssueAction} hidden={hidden}><button type="submit" className={BUTTON}>{t('Отмени изданието', 'Cancel the issue')}</button></ActionForm>
          ) : null}
          {issue.status === 'cancelled' && c.canWork ? (
            <ActionForm action={reopenIssueAction} hidden={hidden}><button type="submit" className={BUTTON}>{t('Върни като чернова', 'Reopen as a draft')}</button></ActionForm>
          ) : null}
        </div>
      </div>

      {sent ? (
        <div className={PANEL}>
          <h2 className="text-sm font-medium">{t('Какво се случи', 'What happened')}</h2>
          <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Fact label={t('Адресирани', 'Intended')}>{figures.intended}</Fact>
            <Fact label={t('Приети от доставчика', 'Accepted by the provider')}>{figures.accepted}</Fact>
            <Fact label={t('Доставени', 'Delivered')}>{showRate(figures.deliveryRate)}</Fact>
            <Fact label={t('Върнати / оплаквания', 'Bounced / complaints')}>{figures.bounced} / {figures.complained}</Fact>
          </dl>
          <p className="mt-3 text-sm">
            <Link href={`${base}/activity?issue=${issue.id}`} className={LINK}>{t('Виж всеки получател', 'See every recipient')}</Link>
          </p>
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_23rem]">
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">{t('Преглед — както ще го види получателят', 'Preview — as the recipient sees it')}</h2>
          <p className="text-xs text-[var(--color-muted)]">
            {t('С примерно име. Долната част — кой изпраща, защо го получавате и връзката за отписване — се добавя автоматично и не може да бъде премахната.', 'With an example name. The footer — who sent it, why you receive it and the unsubscribe link — is added automatically and cannot be removed.')}
          </p>
          <iframe title={t('Преглед на имейла', 'E-mail preview')} sandbox="" srcDoc={preview.html} className="h-[36rem] w-full rounded border border-[var(--color-line)] bg-white" />
        </div>
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">{t('На телефон', 'On a phone')}</h2>
          <p className="text-xs text-[var(--color-muted)]">{t('Кратък текст в пощата', 'Inbox preview text')}: {preview.preview || '—'}</p>
          <iframe title={t('Преглед на телефон', 'Phone preview')} sandbox="" srcDoc={preview.html} className="h-[36rem] w-[23rem] max-w-full rounded border border-[var(--color-line)] bg-white" />
        </div>
      </div>

      {can.edit && c.canWork ? (
        <div className={PANEL}>
          <h2 className="text-sm font-medium">{t('Думите на клиниката', "The clinic's own words")}</h2>
          <p className={`mt-1 ${MUTED}`}>
            {t(
              'Въведението и подписът са Ваши. Самата статия е прегледаният текст от библиотеката и се променя само там. Всяка промяна тук създава нова версия, която трябва да бъде одобрена отново.',
              'The introduction and the sign-off are yours. The article itself is the reviewed text from the library and is changed only there. Any change here makes a new version, which has to be approved again.',
            )}
          </p>
          <ActionForm action={saveIssueTextAction} hidden={hidden} className="mt-3 flex flex-col gap-3">
            <label className={LABEL}>
              {t('Въведение', 'Introduction')}
              <textarea name="intro" rows={3} maxLength={1500} defaultValue={issue.intro} className={INPUT} />
            </label>
            <label className={LABEL}>
              {t('Подпис', 'Sign-off')}
              <textarea name="signoff" rows={4} maxLength={400} defaultValue={issue.signoff} className={INPUT} />
            </label>
            <p className="text-xs text-[var(--color-muted)]">
              {t('Полета', 'Tags')}: {TAGS.filter((tag) => tag.key !== 'unsubscribe.url').map((tag) => `{{${tag.key}}} — ${tag.label[locale]}`).join(' · ')}
            </p>
            <button type="submit" className={`${PRIMARY} w-fit`}>{t('Запази', 'Save')}</button>
          </ActionForm>
        </div>
      ) : null}

      <div id="recipients" className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{sent ? t('Кой беше включен и кой не — както е записано при изпращането', 'Who was included and who was not — as recorded at the moment of sending') : t('Кой ще получи това издание', 'Who will receive this issue')}</h2>
        <p className="text-xs text-[var(--color-muted)]">
          {sent
            ? t('Този списък не се променя след изпращането.', 'This list does not change after sending.')
            : t('Прогноза към този момент. Всеки се проверява отново непосредствено преди изпращане.', 'An estimate as of now. Everyone is checked again immediately before sending.')}
        </p>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>{t('Получател', 'Recipient')}</th>
                <th className={TH}>{t('Получава ли', 'Receives it')}</th>
                <th className={TH}>{t('Защо', 'Why')}</th>
              </tr>
            </thead>
            <tbody>
              {sent
                ? decisions.map((d) => (
                    <tr key={d.email_hash}>
                      <td className={TD}>
                        {d.subscriber_id ? <Link href={`${base}/subscribers/${d.subscriber_id}`} className={LINK}>{addressOf.get(d.email_hash) ?? t('виж абоната', 'see the subscriber')}</Link> : t('изтрит абонат', 'erased subscriber')}
                      </td>
                      <td className={TD}>{d.eligible ? <Tag tone="good">{t('Да', 'Yes')}</Tag> : <Tag tone="quiet">{t('Не', 'No')}</Tag>}</td>
                      <td className={TD}>{REASON_LABELS[d.reason]?.[locale] ?? d.reason}</td>
                    </tr>
                  ))
                : projection.map((p) => (
                    <tr key={p.subscriber.id}>
                      <td className={TD}>
                        <Link href={`${base}/subscribers/${p.subscriber.id}`} className={LINK}>{p.subscriber.first_name ? `${p.subscriber.first_name} · ` : ''}{p.subscriber.email_normalized}</Link>
                      </td>
                      <td className={TD}>{p.eligible ? <Tag tone="good">{t('Да', 'Yes')}</Tag> : <Tag tone="quiet">{t('Не', 'No')}</Tag>}</td>
                      <td className={TD}>{REASON_LABELS[p.reason][locale]}</td>
                    </tr>
                  ))}
              {(sent ? decisions.length : projection.length) === 0 ? (
                <tr><td className={TD} colSpan={3}>{t('В списъка на клиниката още няма никого.', "Nobody is on the clinic's list yet.")}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
