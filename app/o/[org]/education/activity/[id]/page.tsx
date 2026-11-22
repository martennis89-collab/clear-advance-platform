import Link from 'next/link'
import { notFound } from 'next/navigation'
import { MUTED, PANEL } from '@/components/followups/styles'
import { Fact, LINK, TABLE, TD, TH, Tag } from '@/components/newsletter/ui'
import { educationContext } from '@/lib/newsletter/access'
import { formatWhen, type DeliveryRow } from '@/lib/newsletter/domain'

export const dynamic = 'force-dynamic'

const EVENTS: Record<string, { bg: string; en: string }> = {
  delivered: { bg: 'Доставено до пощата на получателя', en: "Delivered to the recipient's mail server" },
  bounced: { bg: 'Върнато окончателно', en: 'Bounced for good' },
  soft_bounced: { bg: 'Временен отказ — доставчикът опитва отново', en: 'Temporary failure — the provider retries' },
  complained: { bg: 'Отбелязано като спам', en: 'Marked as spam' },
  clicked: { bg: 'Кликване върху връзка', en: 'A link was clicked' },
  opened: { bg: 'Отваряне (ненадеждно)', en: 'Opened (unreliable)' },
  unsubscribed: { bg: 'Отписване', en: 'Unsubscribed' },
  failed: { bg: 'Доставчикът не успя да изпрати', en: 'The provider could not send it' },
}

/** One e-mail to one person: the exact message as it was sent, and everything reported about it since. */
export default async function DeliveryPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org, id } = await params
  const c = await educationContext(org)
  const { t, organization, db } = c
  const locale = organization.locale
  const base = `/o/${organization.slug}/education`

  const { data } = await db.from('newsletter_deliveries').select('*').eq('organization_id', organization.id).eq('id', id).maybeSingle()
  const d = data as (DeliveryRow & { body_html: string }) | null
  if (!d) notFound()
  const { data: events } = await db.from('newsletter_provider_events').select('*').eq('organization_id', organization.id).eq('delivery_id', id).order('occurred_at', { ascending: true }).limit(200)
  const when = (iso: string | null) => (iso ? formatWhen(iso, organization.timezone, locale) : '—')

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href={`${base}/activity?issue=${d.issue_id}`} className="text-xs text-[var(--color-muted)] underline underline-offset-4">{t('Изпратени имейли', 'Email activity')}</Link>
        <h1 className="mt-2 text-lg font-medium tracking-tight">{d.subject}</h1>
        <p className={MUTED}>
          {t('До', 'To')} {d.to_address ?? t('изтрит абонат', 'an erased subscriber')}
          {d.subscriber_id ? <> · <Link href={`${base}/subscribers/${d.subscriber_id}`} className={LINK}>{t('виж абоната', 'see the subscriber')}</Link></> : null}
        </p>
      </div>

      <div className={PANEL}>
        <dl className="grid gap-4 sm:grid-cols-3">
          <Fact label={t('От', 'From')}>{d.from_address}</Fact>
          <Fact label={t('Версия на изданието', 'Issue version')}>{d.issue_version}</Fact>
          <Fact label={t('Опити', 'Attempts')}>{d.attempts}</Fact>
          <Fact label={t('Прието от доставчика', 'Accepted by the provider')}>{when(d.accepted_at)}</Fact>
          <Fact label={t('Доставено', 'Delivered')}>{d.delivered_at ? when(d.delivered_at) : <Tag tone="quiet">{t('няма потвърждение', 'not confirmed')}</Tag>}</Fact>
          <Fact label={t('Върнато / оплакване', 'Bounced / complaint')}>{d.bounced_at ? when(d.bounced_at) : d.complained_at ? when(d.complained_at) : '—'}</Fact>
        </dl>
        {d.failure ? <p className="mt-3 text-xs text-[var(--color-muted)]">{t('Причина за неуспех', 'Failure code')}: {d.failure}</p> : null}
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t('Какво съобщи доставчикът', 'What the provider reported')}</h2>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className={TABLE}>
            <thead><tr><th className={TH}>{t('Кога', 'When')}</th><th className={TH}>{t('Събитие', 'Event')}</th></tr></thead>
            <tbody>
              {((events ?? []) as { id: string; type: string; occurred_at: string }[]).map((e) => (
                <tr key={e.id}><td className={TD}>{when(e.occurred_at)}</td><td className={TD}>{EVENTS[e.type]?.[locale] ?? e.type}</td></tr>
              ))}
              {(events ?? []).length === 0 ? <tr><td className={TD} colSpan={2}>{t('Още няма съобщено събитие.', 'No event has been reported yet.')}</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t('Точното писмо, както е изпратено', 'The exact message, as sent')}</h2>
        <iframe title={t('Изпратеното писмо', 'The message sent')} sandbox="" srcDoc={d.body_html} className="h-[40rem] w-full rounded border border-[var(--color-line)] bg-white" />
      </div>
    </section>
  )
}
