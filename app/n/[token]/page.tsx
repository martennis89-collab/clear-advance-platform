import type { Metadata } from 'next'
import { subscriberForToken } from '@/lib/newsletter/dispatch'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { changeFrequency, unsubscribe } from './actions'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Бюлетин', robots: { index: false, follow: false } }

const BUTTON = 'rounded border border-[var(--color-line)] px-3 py-2 text-sm'

/**
 * Where the unsubscribe link in a newsletter leads. Public: the visitor is a
 * subscriber, not a user. It carries the clinic's own name and nobody else's,
 * offers "less often" beside "stop", and shows nothing about the person the
 * link was sent to.
 */
export default async function NewsletterPreferencesPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string; failed?: string }> }) {
  const { token } = await params
  const { done, failed } = await searchParams

  let clinic = ''
  let en = false
  let known = false
  try {
    const admin = createSupabaseAdminClient()
    const found = await subscriberForToken(admin, token)
    if (found) {
      known = true
      const { data } = await admin.from('organizations').select('name, locale').eq('id', found.organization_id).maybeSingle()
      clinic = data?.name ?? ''
      en = data?.locale === 'en'
    }
  } catch {
    // Unconfigured, or the tables are not there yet: the page still renders, and does nothing.
  }
  const t = (bg: string, english: string) => (en ? english : bg)
  const from = clinic ? t(` на ${clinic}`, ` from ${clinic}`) : ''

  return (
    <main lang={en ? 'en' : 'bg'} className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-6 py-12">
      {failed ? (
        <>
          <h1 className="text-lg font-medium tracking-tight">{t('Нещо се обърка', 'Something went wrong')}</h1>
          <p className="text-sm text-[var(--color-muted)]">{t('Не успяхме да запишем избора Ви. Моля, опитайте отново или отговорете на писмото.', 'We could not record your choice. Please try again, or reply to the e-mail.')}</p>
        </>
      ) : done === 'unsubscribed' ? (
        <>
          <h1 className="text-lg font-medium tracking-tight">{t('Отписахте се', 'You are unsubscribed')}</h1>
          <p className="text-sm text-[var(--color-muted)]">
            {t(
              `Няма да получавате повече бюлетина${from} на този адрес. Това не засяга записани часове, нито други клиники.`,
              `You will not receive the newsletter${from} at this address again. This does not affect any appointment, or any other clinic.`,
            )}
          </p>
        </>
      ) : done ? (
        <>
          <h1 className="text-lg font-medium tracking-tight">{t('Записано', 'Saved')}</h1>
          <p className="text-sm text-[var(--color-muted)]">
            {done === 'fortnightly'
              ? t(`Ще получавате бюлетина${from} през седмица.`, `You will receive the newsletter${from} every other week.`)
              : done === 'paused'
                ? t(`Бюлетинът${from} е спрян временно. Можете да го включите отново от същата връзка.`, `The newsletter${from} is paused. You can switch it back on from the same link.`)
                : t(`Ще получавате бюлетина${from} всяка седмица.`, `You will receive the newsletter${from} every week.`)}
          </p>
        </>
      ) : (
        <>
          <h1 className="text-lg font-medium tracking-tight">{t(`Бюлетинът${from}`, `The newsletter${from}`)}</h1>
          <p className="text-sm text-[var(--color-muted)]">{t('Изберете как да продължим. Изборът важи само за този адрес и само за тази клиника.', 'Choose how to go on. Your choice applies to this address and this clinic only.')}</p>
          {known ? (
            <div className="flex flex-col gap-2">
              <form action={changeFrequency}>
                <input type="hidden" name="token" value={token} />
                <input type="hidden" name="frequency" value="fortnightly" />
                <button type="submit" className={`${BUTTON} w-full text-left`}>{t('По-рядко — през седмица', 'Less often — every other week')}</button>
              </form>
              <form action={changeFrequency}>
                <input type="hidden" name="token" value={token} />
                <input type="hidden" name="frequency" value="paused" />
                <button type="submit" className={`${BUTTON} w-full text-left`}>{t('Спри временно', 'Pause for now')}</button>
              </form>
              <form action={changeFrequency}>
                <input type="hidden" name="token" value={token} />
                <input type="hidden" name="frequency" value="weekly" />
                <button type="submit" className={`${BUTTON} w-full text-left`}>{t('Всяка седмица', 'Every week')}</button>
              </form>
            </div>
          ) : null}
          <form action={unsubscribe}>
            <input type="hidden" name="token" value={token} />
            <button type="submit" className="w-full rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white">{t('Отпиши ме', 'Unsubscribe me')}</button>
          </form>
        </>
      )}
    </main>
  )
}
