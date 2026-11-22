import { ActionForm } from '@/components/followups/ActionForm'
import { INPUT, LABEL, MUTED, PANEL, PRIMARY } from '@/components/followups/styles'
import { requireOrgMember } from '@/lib/auth'
import { FU_PURPOSES } from '@/lib/followups/domain'
import { getSettings, globalPaused } from '@/lib/followups/store'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { saveSettings } from '../actions'

export const dynamic = 'force-dynamic'

const clock = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/**
 * What the clinic decides for itself: a stop button, the hours in which nothing
 * is sent, which kinds of message it has a basis for, and the contact details
 * its messages show.
 *
 * Whether sending is switched on at all is shown here but not set here. That
 * is the operator's, in the platform console.
 */
export default async function FollowupSettingsPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const context = await requireOrgMember(org)
  const { organization } = context
  const locale = organization.locale
  const t = (bg: string, english: string) => (locale === 'en' ? english : bg)
  const supabase = await createSupabaseServerClient()
  const settings = await getSettings(supabase, organization.id)
  if (!settings) return null
  const paused = await globalPaused(supabase)
  const isOwner = Boolean(context.session.profile?.is_platform_admin || context.role === 'owner' || context.role === 'admin')

  const sending = !settings.sending_enabled
    ? t('Изпращането на имейли не е включено за клиниката. Нищо не се изпраща на пациенти.', 'E-mail sending is not switched on for this clinic. Nothing is sent to patients.')
    : paused
      ? t('Clear Advance е спрял временно всички съобщения.', 'All sending is paused by Clear Advance.')
      : !organization.patient_email_from
        ? t('Няма потвърден адрес на подател. Нищо не се изпраща на пациенти.', 'There is no confirmed sender address. Nothing is sent to patients.')
        : settings.paused
          ? t('Клиниката е спряла проследяването. Нищо не се изпраща на пациенти.', 'The clinic has paused follow-ups. Nothing is sent to patients.')
          : t('Изпращането е включено за клиниката. Изпращат се само включените поредици.', 'Sending is switched on for this clinic. Only sequences that are switched on send anything.')

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Настройки на проследяването', 'Follow-up settings')}</h1>
        <p className={MUTED}>{sending}</p>
        {organization.patient_email_from ? (
          <p className="mt-1 text-xs text-[var(--color-muted)]">
            {t('Подател', 'Sender')}: {organization.patient_email_from}
            {organization.patient_email_reply_to ? ` · ${t('отговори до', 'replies to')} ${organization.patient_email_reply_to}` : ''}
          </p>
        ) : null}
      </div>

      <ActionForm action={saveSettings} hidden={{ org }} className="flex flex-col gap-6">
        <fieldset disabled={!isOwner} className="flex flex-col gap-6">
          <div className={PANEL}>
            <h2 className="text-sm font-medium">{t('Спиране', 'Pause')}</h2>
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input type="checkbox" name="paused" value="1" defaultChecked={settings.paused} className="mt-1" />
              <span>
                {t('Спри всички автоматични съобщения на клиниката', "Stop all of the clinic's automatic messages")}
                <span className="block text-xs text-[var(--color-muted)]">
                  {t(
                    'Съобщение, чийто момент настъпи по време на паузата, не се изпраща по-късно. Задачите за екипа продължават.',
                    'A message that comes due during the pause is not sent later. Tasks for the team continue.',
                  )}
                </span>
              </span>
            </label>
          </div>

          <div className={PANEL}>
            <h2 className="text-sm font-medium">{t('Тихи часове', 'Quiet hours')}</h2>
            <p className="mt-1 text-xs text-[var(--color-muted)]">
              {t(`Нищо не се изпраща между тези часове (${organization.timezone}). Съобщението изчаква до края им.`, `Nothing is sent between these hours (${organization.timezone}). A message waits until they end.`)}
            </p>
            <div className="mt-3 flex flex-wrap gap-3">
              <label className={LABEL}>
                {t('От', 'From')}
                <input type="time" name="quiet_from" defaultValue={clock(settings.quiet_from)} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('До', 'Until')}
                <input type="time" name="quiet_to" defaultValue={clock(settings.quiet_to)} className={INPUT} />
              </label>
            </div>
          </div>

          <div className={PANEL}>
            <h2 className="text-sm font-medium">{t('Видове съобщения, за които клиниката има основание', 'Kinds of message the clinic has a basis for')}</h2>
            <p className="mt-1 text-xs text-[var(--color-muted)]">
              {t(
                'Отбелязването тук е решение на клиниката и не замества правна преценка. Поредица от неотбелязан вид не може да бъде включена.',
                "Ticking a box is the clinic's decision and does not replace legal advice. A sequence of a kind that is not ticked cannot be switched on.",
              )}
            </p>
            <div className="mt-3 flex flex-col gap-2">
              {FU_PURPOSES.map((purpose) => (
                <label key={purpose.key} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name={`purpose_${purpose.key}`} value="1" defaultChecked={settings.purposes_approved[purpose.key] === true} className="mt-1" />
                  <span>
                    {purpose.label[locale]}
                    <span className="block text-xs text-[var(--color-muted)]">{purpose.text[locale]}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className={PANEL}>
            <h2 className="text-sm font-medium">{t('Данни, които се показват в съобщенията', 'Details shown in messages')}</h2>
            <p className="mt-1 text-xs text-[var(--color-muted)]">
              {t(
                'Съобщение, на което липсва нужна информация, не се изпраща, а се създава задача.',
                'A message that is missing something it needs is not sent; a task is created instead.',
              )}
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className={LABEL}>
                {t('Подпис (име на подателя)', 'Signature (sender name)')}
                <input type="text" name="sender_name" maxLength={120} defaultValue={settings.sender_name ?? ''} placeholder={t(`Екипът на ${organization.name}`, `The team at ${organization.name}`)} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Телефон', 'Telephone')}
                <input type="text" name="brand_phone" maxLength={40} defaultValue={settings.brand.phone ?? ''} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Имейл на клиниката', 'Clinic e-mail')}
                <input type="email" name="brand_email" maxLength={160} defaultValue={settings.brand.email ?? ''} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Адрес', 'Address')}
                <input type="text" name="brand_address" maxLength={200} defaultValue={settings.brand.address ?? ''} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Сайт (https://)', 'Website (https://)')}
                <input type="url" name="link_website" defaultValue={settings.links.website ?? ''} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Онлайн записване (https://)', 'Online booking (https://)')}
                <input type="url" name="link_booking" defaultValue={settings.links.booking ?? ''} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Страница с начини на плащане (https://)', 'Payment options page (https://)')}
                <input type="url" name="link_finance" defaultValue={settings.links.finance ?? ''} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Промяна на час (https://)', 'Rescheduling (https://)')}
                <input type="url" name="link_reschedule" defaultValue={settings.links.reschedule ?? ''} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Цвят на линията в имейла (#rrggbb)', 'Accent colour in the e-mail (#rrggbb)')}
                <input type="text" name="brand_color" pattern="#[0-9a-fA-F]{6}" defaultValue={settings.brand.color ?? ''} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t('Текст под съобщението', 'Text under the message')}
                <input type="text" name="brand_footer" maxLength={300} defaultValue={settings.brand.footer ?? ''} className={INPUT} />
              </label>
            </div>
          </div>
        </fieldset>
        {isOwner ? (
          <button type="submit" className={`${PRIMARY} w-fit`}>{t('Запази', 'Save')}</button>
        ) : (
          <p className={MUTED}>{t('Само собственик на клиниката може да променя тези настройки.', 'Only an owner of the clinic can change these settings.')}</p>
        )}
      </ActionForm>
    </section>
  )
}
