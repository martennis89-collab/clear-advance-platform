import { ActionForm } from '@/components/followups/ActionForm'
import { BUTTON, INPUT, LABEL, MUTED, PANEL, PRIMARY } from '@/components/followups/styles'
import { Fact, Tag } from '@/components/newsletter/ui'
import { educationContext } from '@/lib/newsletter/access'
import { DEFAULT_SIGNOFF } from '@/lib/newsletter/content'
import { WEEKDAYS, formatWhen, minutesToHHMM, nextSlot } from '@/lib/newsletter/domain'
import { saveApprovalPolicyAction, saveBrandAction, saveScheduleAction, setPausedAction } from '../actions'

export const dynamic = 'force-dynamic'

/**
 * What the clinic decides for itself: its day and hour, who approves, what its
 * messages carry, and a stop button.
 *
 * The sender address and whether sending is switched on at all are shown here
 * but set by Clear Advance, after the sending domain was checked.
 */
export default async function EducationSettingsPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const c = await educationContext(org)
  const { t, organization, settings } = c
  if (!settings) return null
  const locale = organization.locale
  const now = new Date().toISOString()
  const hidden = { org }
  const brand = settings.brand

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Настройки на бюлетина', 'Newsletter settings')}</h1>
        <p className={MUTED}>{t('Изпращане, отговорност и вид на писмата.', 'Sending, responsibility and how the messages look.')}</p>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Пауза', 'Pause')}</h2>
        <p className={`mt-1 ${MUTED}`}>
          {settings.paused
            ? t('Бюлетинът е на пауза. Нищо не се изпраща, дори да има насрочено издание.', 'The newsletter is paused. Nothing is sent, even if an issue is scheduled.')
            : t('Спира всичко наведнъж. Издание, чийто час мине по време на пауза, не се изпраща със закъснение — насрочва се отново.', 'Stops everything at once. An issue whose time passes during a pause is not sent late — it is scheduled again.')}
        </p>
        {c.isOwner ? (
          <ActionForm action={setPausedAction} hidden={{ ...hidden, paused: settings.paused ? '0' : '1' }} className="mt-3">
            <button type="submit" className={BUTTON}>{settings.paused ? t('Свали паузата', 'Lift the pause') : t('Спри бюлетина на пауза', 'Pause the newsletter')}</button>
          </ActionForm>
        ) : null}
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Подател', 'Sender')}</h2>
        <dl className="mt-3 grid gap-4 sm:grid-cols-3">
          <Fact label={t('От', 'From')}>{settings.sender_from ?? t('Не е зададен', 'Not set')}</Fact>
          <Fact label={t('Домейн', 'Domain')}>
            {settings.sender_verified ? <Tag tone="good">{t('Проверен', 'Verified')}</Tag> : <Tag tone="wait">{t('Изисква проверка', 'Needs verification')}</Tag>}
          </Fact>
          <Fact label={t('Изпращане', 'Sending')}>
            {settings.sending_enabled ? <Tag tone="good">{t('Включено', 'On')}</Tag> : <Tag tone="quiet">{t('Изключено', 'Off')}</Tag>}
          </Fact>
        </dl>
        <p className="mt-3 text-xs text-[var(--color-muted)]">
          {t(
            'Адресът на подателя и включването на изпращането се задават от Clear Advance, след проверка на SPF, DKIM и DMARC за домейна на клиниката.',
            "The sender address and switching sending on are set by Clear Advance, after SPF, DKIM and DMARC were checked for the clinic's domain.",
          )}
        </p>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Ден и час', 'Day and time')}</h2>
        <p className={`mt-1 ${MUTED}`}>
          {t('Следващ обичаен час', 'Next usual slot')}: {formatWhen(nextSlot(now, settings.weekday, settings.send_minutes, organization.timezone), organization.timezone, locale)}
        </p>
        <ActionForm action={saveScheduleAction} hidden={hidden} className="mt-3 flex flex-wrap items-end gap-3">
          <fieldset disabled={!c.isOwner} className="contents">
            <label className={LABEL}>
              {t('Ден', 'Day')}
              <select name="weekday" defaultValue={settings.weekday} className={INPUT}>
                {WEEKDAYS.map((day, i) => <option key={day.en} value={i + 1}>{day[locale]}</option>)}
              </select>
            </label>
            <label className={LABEL}>
              {t('Час', 'Time')} ({organization.timezone})
              <input type="time" name="time" defaultValue={minutesToHHMM(settings.send_minutes)} required className={INPUT} />
            </label>
            <button type="submit" className={PRIMARY}>{t('Запази', 'Save')}</button>
          </fieldset>
        </ActionForm>
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          {t('Това е часът по подразбиране за нови насрочвания. Вече насрочените издания запазват своя час.', 'This is the default for new schedules. Issues already scheduled keep their time.')}
        </p>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Кой одобрява изданията', 'Who approves the issues')}</h2>
        <ActionForm action={saveApprovalPolicyAction} hidden={hidden} className="mt-3 flex flex-col gap-3">
          <fieldset disabled={!c.isOwner} className="flex flex-col gap-3">
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="approval_policy" value="clinic" defaultChecked={settings.approval_policy === 'clinic'} className="mt-1" />
              <span>{t('Собственик на клиниката одобрява всяко издание преди насрочване.', 'An owner of the clinic approves every issue before it is scheduled.')}</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="approval_policy" value="delegated" defaultChecked={settings.approval_policy === 'delegated'} className="mt-1" />
              <span>{t('Клиниката е възложила одобрението на своя мениджър от Clear Advance.', 'The clinic has handed approval to its manager at Clear Advance.')}</span>
            </label>
            <label className={LABEL}>
              {t('При възлагане: кой го е решил и кога', 'If handed over: who decided it, and when')}
              <input type="text" name="delegation_note" maxLength={500} defaultValue={settings.delegation_note ?? ''} className={INPUT} />
            </label>
            <button type="submit" className={`${PRIMARY} w-fit`}>{t('Запази', 'Save')}</button>
          </fieldset>
        </ActionForm>
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          {t('Само собственик на клиниката може да промени това. Всяко одобрение се записва с името на одобрилия.', 'Only an owner of the clinic can change this. Every approval is recorded with who gave it.')}
        </p>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Какво носят писмата', 'What the messages carry')}</h2>
        <ActionForm action={saveBrandAction} hidden={hidden} className="mt-3 flex flex-col gap-3">
          <fieldset disabled={!c.isOwner} className="grid gap-3 sm:grid-cols-2">
            <label className={LABEL}>{t('Адрес за отговор', 'Reply address')}<input type="email" name="reply_to" defaultValue={settings.sender_reply_to ?? ''} className={INPUT} /></label>
            <label className={LABEL}>{t('Телефон', 'Telephone')}<input type="text" name="phone" maxLength={40} defaultValue={brand.phone ?? ''} className={INPUT} /></label>
            <label className={LABEL}>{t('Сайт (https://)', 'Website (https://)')}<input type="url" name="website" maxLength={300} defaultValue={brand.website ?? ''} className={INPUT} /></label>
            <label className={LABEL}>{t('Адрес на клиниката', 'Clinic address')}<input type="text" name="address" maxLength={200} defaultValue={brand.address ?? ''} className={INPUT} /></label>
            <label className={LABEL}>{t('Цвят на акцента (#rrggbb)', 'Accent colour (#rrggbb)')}<input type="text" name="color" maxLength={7} defaultValue={brand.color ?? ''} className={INPUT} /></label>
            <label className={LABEL}>{t('Допълнителен ред в долната част', 'Extra line in the footer')}<input type="text" name="footer" maxLength={300} defaultValue={brand.footer ?? ''} className={INPUT} /></label>
            <label className={`${LABEL} sm:col-span-2`}>
              {t('Подпис по подразбиране за нови издания', 'Default sign-off for new issues')}
              <textarea name="signoff" rows={4} maxLength={400} defaultValue={brand.signoff ?? DEFAULT_SIGNOFF} className={INPUT} />
            </label>
            <label className="flex items-start gap-2 text-sm sm:col-span-2">
              <input type="checkbox" name="click_tracking" defaultChecked={settings.click_tracking} className="mt-1" />
              <span>
                {t('Отчитай кликванията върху връзки в бюлетина', 'Count clicks on links in the newsletter')}
                <span className="block text-xs text-[var(--color-muted)]">
                  {t(
                    'Включвайте само ако е описано в уведомлението за поверителност на клиниката. Докато е изключено, „кликнали“ не се показва никъде.',
                    "Switch on only if the clinic's privacy notice covers it. While off, “clicked” is not shown anywhere.",
                  )}
                </span>
              </span>
            </label>
            <button type="submit" className={`${PRIMARY} w-fit`}>{t('Запази', 'Save')}</button>
          </fieldset>
        </ActionForm>
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          {t('Връзката за отписване и редът „защо получавате това писмо“ са във всяко писмо и не се изключват.', 'The unsubscribe link and the “why you receive this” line are in every message and cannot be switched off.')}
        </p>
      </div>
    </section>
  )
}
