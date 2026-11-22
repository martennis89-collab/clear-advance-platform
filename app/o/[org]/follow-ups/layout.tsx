import Link from 'next/link'
import { requireOrgMember } from '@/lib/auth'
import { getSettings } from '@/lib/followups/store'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

/**
 * The follow-up section of a clinic's dashboard.
 *
 * It exists only for a clinic an operator has switched it on for. Everyone
 * else - and a database the follow-up migrations have not reached yet - gets
 * one sentence instead of the screens.
 */
export default async function FollowupLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ org: string }>
}) {
  const { org } = await params
  const { organization } = await requireOrgMember(org)
  const en = organization.locale === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)

  let enabled = false
  try {
    enabled = (await getSettings(await createSupabaseServerClient(), organization.id))?.enabled === true
  } catch {
    // The tables are not there yet. Same answer as "not switched on".
  }

  if (!enabled) {
    return (
      <section className="flex flex-col gap-3">
        <h1 className="text-lg font-medium tracking-tight">{t('Проследяване', 'Follow-ups')}</h1>
        <p className="text-sm text-[var(--color-muted)]">
          {t(
            'Проследяването на пациенти не е включено за тази клиника. Свържете се с Clear Advance, ако желаете да го използвате.',
            'Patient follow-up is not switched on for this clinic. Contact Clear Advance if you would like to use it.',
          )}
        </p>
      </section>
    )
  }

  const base = `/o/${organization.slug}/follow-ups`
  const links = [
    { href: base, label: t('Днес', 'Today') },
    { href: `${base}/templates`, label: t('Шаблони', 'Templates') },
    { href: `${base}/sequences`, label: t('Поредици', 'Sequences') },
    { href: `${base}/settings`, label: t('Настройки', 'Settings') },
  ]

  return (
    <div className="flex flex-col gap-6">
      <nav aria-label={t('Проследяване', 'Follow-ups')} className="flex flex-wrap gap-4 border-b border-[var(--color-line)] pb-3 text-sm">
        <span className="font-medium">{t('Проследяване', 'Follow-ups')}</span>
        {links.map((link) => (
          <Link key={link.href} href={link.href} className="underline underline-offset-4">
            {link.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  )
}
