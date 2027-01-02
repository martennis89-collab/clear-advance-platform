import { ActionForm } from '@/components/followups/ActionForm'
import { BUTTON, INPUT, LABEL, PRIMARY } from '@/components/followups/styles'
import { formatWhen, issueActions, type IssueRow, type Locale } from '@/lib/newsletter/domain'
import { approveIssueAction, disapproveIssueAction, takeUpIssueAction } from './actions'

/**
 * Yes, no, or take it up again - the three things a person can say about a
 * clinic's copy of an article.
 *
 * Shown to the clinic's owner or admin and to its assigned Clear Advance
 * manager. What they may actually do is decided by the guard trigger of
 * migration 0041: a button shown by mistake is still refused by the database.
 *
 * Saying nothing is also an answer, and the text here says so before the
 * fact: an unchecked issue with a send time is approved automatically at
 * that time.
 */
export function CheckControls({
  org,
  issue,
  timeZone,
  locale,
  compact = false,
}: {
  org: string
  issue: Pick<IssueRow, 'id' | 'version' | 'status' | 'approved_version' | 'send_at' | 'disapproval_reason'>
  timeZone: string
  locale: Locale
  compact?: boolean
}) {
  const t = (bg: string, en: string) => (locale === 'en' ? en : bg)
  const can = issueActions(issue)
  const hidden = { org, issue_id: issue.id, version: issue.version }

  if (can.takeUp) {
    return (
      <ActionForm action={takeUpIssueAction} hidden={hidden} className="flex max-w-md flex-col gap-2">
        <p className="text-xs text-[var(--color-muted)]">
          {t(
            'Изданието е неодобрено и няма да бъде изпратено. Ако го върнете, то получава следващия свободен обичаен час и отново е непроверено.',
            'The issue is disapproved and will not be sent. If you take it up again it gets the next free usual slot and is unchecked again.',
          )}
        </p>
        <button type="submit" className={`${BUTTON} w-fit`}>{t('Върни изданието', 'Take the issue up again')}</button>
      </ActionForm>
    )
  }
  if (!can.approve && !can.disapprove) return null

  return (
    <div className="flex flex-wrap items-start gap-4">
      {can.approve ? (
        <ActionForm action={approveIssueAction} hidden={hidden} className="flex max-w-md flex-col gap-2">
          {compact ? null : (
            <p className="text-xs text-[var(--color-muted)]">
              {issue.send_at && issue.status === 'scheduled'
                ? t(
                    `Ако никой не го одобри или спре, изданието ще бъде одобрено автоматично и изпратено на ${formatWhen(issue.send_at, timeZone, locale)}. С одобрението отбелязвате, че човек е прочел точно версия ${issue.version}.`,
                    `If nobody approves or stops it, the issue is approved automatically and sent on ${formatWhen(issue.send_at, timeZone, locale)}. Approving records that a person read exactly version ${issue.version}.`,
                  )
                : t(
                    `Одобрявате точно версия ${issue.version}. При всяка промяна на текста одобрението отпада.`,
                    `You approve exactly version ${issue.version}. Any change to the wording removes the approval.`,
                  )}
            </p>
          )}
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" name="read" value="yes" required /> {t(`Прочетох версия ${issue.version}`, `I have read version ${issue.version}`)}
          </label>
          <button type="submit" className={`${PRIMARY} w-fit`}>{t('Одобри изданието', 'Approve the issue')}</button>
        </ActionForm>
      ) : null}
      {can.disapprove ? (
        <ActionForm action={disapproveIssueAction} hidden={hidden} className="flex max-w-md flex-col gap-2">
          {compact ? null : (
            <label className={LABEL}>
              {t('Причина (по желание) — вижда я Clear Advance', 'Reason (optional) — Clear Advance sees it')}
              <input type="text" name="reason" maxLength={500} className={INPUT} />
            </label>
          )}
          <button type="submit" className={`${BUTTON} w-fit`}>{t('Не одобрявам — не изпращай', 'Disapprove — do not send')}</button>
        </ActionForm>
      ) : null}
    </div>
  )
}
