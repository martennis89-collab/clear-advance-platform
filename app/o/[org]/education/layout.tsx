import Link from 'next/link'
import { educationContext } from '@/lib/newsletter/access'
import { BLOCKER_LABELS, type Blocker } from '@/lib/newsletter/domain'
import { newsletterProvider, newsletterSendingEnabledInEnv } from '@/lib/newsletter/provider'
import { globalPaused } from '@/lib/newsletter/service'

export const dynamic = 'force-dynamic'

/**
 * Patient education: the clinic's weekly newsletter.
 *
 * The section exists only for a clinic an operator switched it on for (the
 * feature flag, `newsletter_settings.enabled`). Everyone else - and a database
 * migration 0036 has not reached - gets one sentence.
 *
 * Above every screen is one line saying whether anything can actually be sent
 * right now, so nobody has to wonder.
 */
export default async function EducationLayout({ children, params }: { children: React.ReactNode; params: Promise<{ org: string }> }) {
  const { org } = await params
  const c = await educationContext(org)
  const { t, settings, organization } = c
  const locale = organization.locale

  if (!settings?.enabled) {
    return (
      <section className="flex flex-col gap-3">
        <h1 className="text-lg font-medium tracking-tight">{t('Обучение на пациентите', 'Patient education')}</h1>
        <p className="text-sm text-[var(--color-muted)]">
          {t(
            'Седмичният образователен бюлетин не е включен за тази клиника. Свържете се с Clear Advance, ако желаете да го използвате.',
            'The weekly educational newsletter is not switched on for this clinic. Contact Clear Advance if you would like to use it.',
          )}
        </p>
      </section>
    )
  }

  const why: Blocker[] = []
  if (!newsletterSendingEnabledInEnv()) why.push('env_off')
  else if (!newsletterProvider()) why.push('no_provider')
  if (await globalPaused(c.db)) why.push('global_paused')
  if (!settings.sending_enabled) why.push('sending_off')
  if (settings.paused) why.push('clinic_paused')
  if (!settings.sender_from) why.push('no_sender')
  else if (!settings.sender_verified) why.push('sender_unverified')

  const base = `/o/${organization.slug}/education`
  const links = [
    { href: base, label: t('Начало', 'Overview') },
    { href: `${base}/newsletters`, label: t('Бюлетини', 'Newsletters') },
    { href: `${base}/subscribers`, label: t('Абонати', 'Subscribers') },
    { href: `${base}/activity`, label: t('Изпратени имейли', 'Email activity') },
    { href: `${base}/analytics`, label: t('Анализи', 'Analytics') },
    { href: `${base}/settings`, label: t('Настройки', 'Settings') },
  ]

  return (
    <div className="flex flex-col gap-6">
      <nav aria-label={t('Обучение на пациентите', 'Patient education')} className="flex flex-wrap gap-x-4 gap-y-2 border-b border-[var(--color-line)] pb-3 text-sm">
        <span className="font-medium">{t('Обучение на пациентите', 'Patient education')}</span>
        {links.map((link) => (
          <Link key={link.href} href={link.href} className="underline underline-offset-4">
            {link.label}
          </Link>
        ))}
      </nav>

      {why.length ? (
        <div role="status" className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-medium">{t('В момента нищо не се изпраща на пациенти.', 'Nothing is being sent to patients at the moment.')}</p>
          <ul className="mt-1 list-disc pl-5 text-xs">
            {why.map((b) => (
              <li key={b}>{BLOCKER_LABELS[b][locale]}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div role="status" className="rounded border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {t('Изпращането е включено. Одобрените и насрочени издания се изпращат в своя час.', 'Sending is on. Approved, scheduled issues are sent at their time.')}
        </div>
      )}

      {c.isAgency && !c.assigned ? (
        // The screens are not rendered at all: with nothing readable they would show zeros that look like facts.
        <p className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm text-[var(--color-muted)]">
          You are signed in as Clear Advance staff and are not assigned to this clinic&apos;s newsletter, so its subscribers, issues and activity are not shown to you. An assignment is made in the platform console, under Patient education.
        </p>
      ) : (
        children
      )}
    </div>
  )
}
