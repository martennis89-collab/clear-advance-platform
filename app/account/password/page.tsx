import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ChangePasswordForm, type ChangePasswordCopy } from '@/components/ChangePasswordForm'
import { getSessionUser, landingPathFor, localeFor } from '@/lib/auth'
import { MIN_PASSWORD_LENGTH } from '@/lib/password'

export const dynamic = 'force-dynamic'

/**
 * Deliberately outside /o/[org] and /admin: it has to be reachable by a login
 * that is being held back from both until it has chosen its own password, so it
 * uses getSessionUser directly rather than the guards that would redirect here.
 */
export default async function ChangePasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ required?: string }>
}) {
  const session = await getSessionUser()
  if (!session) redirect('/login?next=/account/password')

  const { required } = await searchParams
  const en = (await localeFor(session)) === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)
  const forced = session.mustChangePassword || required === '1'

  const copy: ChangePasswordCopy = {
    current: t('Текуща парола', 'Current password'),
    next: t('Нова парола', 'New password'),
    confirm: t('Повтори новата парола', 'Repeat the new password'),
    hint: t(
      `Поне ${MIN_PASSWORD_LENGTH} знака. Фраза от няколко думи е най-лесна за запомняне.`,
      `At least ${MIN_PASSWORD_LENGTH} characters. A phrase of several words is easiest to remember.`,
    ),
    submit: t('Запази новата парола', 'Save new password'),
    pending: t('Запазване…', 'Saving…'),
    errors: {
      current_missing: t('Въведи текущата парола.', 'Enter your current password.'),
      too_short: t(
        `Новата парола трябва да е поне ${MIN_PASSWORD_LENGTH} знака.`,
        `The new password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
      ),
      too_long: t('Паролата е твърде дълга (до 72 байта).', 'That password is too long (72 bytes at most).'),
      mismatch: t('Двете нови пароли не съвпадат.', 'The two new passwords do not match.'),
      same_as_current: t(
        'Новата парола трябва да е различна от текущата.',
        'The new password must be different from the current one.',
      ),
      wrong_current: t('Текущата парола е грешна.', 'The current password is incorrect.'),
      weak: t('Тази парола е твърде лесна за налучкване. Избери друга.', 'That password is too easy to guess. Choose another.'),
      failed: t('Паролата не можа да бъде сменена. Опитай отново.', 'The password could not be changed. Please try again.'),
    },
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 px-6" lang={en ? 'en' : 'bg'}>
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Смяна на парола', 'Change password')}</h1>
        {forced ? (
          <p className="mt-1 text-sm text-[var(--color-muted)]">
            {t(
              'Входът ти е със създадена от нас парола. Избери своя собствена, преди да продължиш.',
              'You signed in with a password we generated. Choose your own before you continue.',
            )}
          </p>
        ) : null}
      </div>

      <ChangePasswordForm copy={copy} />

      {!forced ? (
        <Link
          href={await landingPathFor(session)}
          className="text-xs text-[var(--color-muted)] underline underline-offset-4"
        >
          {t('Назад', 'Back')}
        </Link>
      ) : null}
    </main>
  )
}
