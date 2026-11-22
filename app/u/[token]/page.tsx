import type { Metadata } from 'next'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { leadForToken } from '@/lib/followups/unsubscribe'
import { unsubscribe } from './actions'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Отписване', robots: { index: false, follow: false } }

/**
 * Where the unsubscribe link in a message leads. Public: the visitor is a
 * patient, not a user. It shows the clinic's name and one button, and never
 * anything about the person the link was sent to.
 */
export default async function UnsubscribePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>
  searchParams: Promise<{ done?: string; failed?: string }>
}) {
  const { token } = await params
  const { done, failed } = await searchParams

  let clinic = ''
  let en = false
  const admin = createSupabaseAdminClient()
  const found = await leadForToken(admin, token)
  if (found) {
    const { data } = await admin.from('organizations').select('name, locale').eq('id', found.organization_id).maybeSingle()
    clinic = data?.name ?? ''
    en = data?.locale === 'en'
  }
  const t = (bg: string, english: string) => (en ? english : bg)

  return (
    <main lang={en ? 'en' : 'bg'} className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-6 py-12">
      {done ? (
        <>
          <h1 className="text-lg font-medium tracking-tight">{t('Отписахте се', 'You are unsubscribed')}</h1>
          <p className="text-sm text-[var(--color-muted)]">
            {t(
              'Няма да получавате повече такива съобщения на този адрес. Ако имате записан час, клиниката може да се свърже с Вас по телефона.',
              'You will not receive further messages like this at this address. If you have an appointment, the clinic may still telephone you.',
            )}
          </p>
        </>
      ) : failed ? (
        <>
          <h1 className="text-lg font-medium tracking-tight">{t('Нещо се обърка', 'Something went wrong')}</h1>
          <p className="text-sm text-[var(--color-muted)]">
            {t('Не успяхме да запишем отписването. Моля, опитайте отново или отговорете на съобщението.', 'We could not record that. Please try again, or reply to the message.')}
          </p>
        </>
      ) : (
        <>
          <h1 className="text-lg font-medium tracking-tight">{t('Отписване от съобщения', 'Unsubscribe from messages')}</h1>
          <p className="text-sm text-[var(--color-muted)]">
            {clinic
              ? t(`Натиснете бутона, за да спрете имейлите от ${clinic} на този адрес.`, `Press the button to stop e-mails from ${clinic} to this address.`)
              : t('Натиснете бутона, за да спрете имейлите на този адрес.', 'Press the button to stop e-mails to this address.')}
          </p>
          <form action={unsubscribe}>
            <input type="hidden" name="token" value={token} />
            <button type="submit" className="rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white">
              {t('Отпиши ме', 'Unsubscribe me')}
            </button>
          </form>
        </>
      )}
    </main>
  )
}
