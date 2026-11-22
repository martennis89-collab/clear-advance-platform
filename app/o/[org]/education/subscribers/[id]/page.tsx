import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/followups/ActionForm'
import { BUTTON, INPUT, LABEL, MUTED, PANEL, PRIMARY } from '@/components/followups/styles'
import { Fact, LINK, SubscriberTag, TABLE, TD, TH, Tag } from '@/components/newsletter/ui'
import { educationContext } from '@/lib/newsletter/access'
import { REASON_LABELS, decide, formatWhen, type DeliveryRow, type IssueRow, type SubscriberState } from '@/lib/newsletter/domain'
import { plannedSendAt } from '@/lib/newsletter/dispatch'
import { listIssues } from '@/lib/newsletter/service'
import { eraseSubscriberAction, recordPermissionAction, resubscribeAction, setFrequencyAction, stopSubscriberAction } from '../../actions'

export const dynamic = 'force-dynamic'

const EVENT: Record<string, { bg: string; en: string }> = {
  opt_in: { bg: 'Поискал е бюлетина', en: 'Asked for the newsletter' },
  legal_basis_documented: { bg: 'Документирано друго основание', en: 'Another basis documented' },
  review_required: { bg: 'Добавен без разрешение — за преглед', en: 'Added with no permission — for review' },
  withdrawn: { bg: 'Оттеглено / отписан', en: 'Withdrawn / unsubscribed' },
}
const SOURCE: Record<string, { bg: string; en: string }> = {
  form: { bg: 'формуляр', en: 'form' },
  staff: { bg: 'екипът на клиниката', en: "the clinic's team" },
  import: { bg: 'пренесено от запитванията', en: 'brought in from enquiries' },
  unsubscribe_link: { bg: 'връзката за отписване', en: 'the unsubscribe link' },
  provider: { bg: 'пощенският доставчик', en: 'the mail provider' },
  system: { bg: 'системата', en: 'the system' },
}
const DELIVERY: Record<string, { bg: string; en: string }> = {
  queued: { bg: 'Чака', en: 'Waiting' },
  accepted: { bg: 'Прието от доставчика (още не е потвърдено доставяне)', en: 'Accepted by the provider (delivery not yet confirmed)' },
  delivered: { bg: 'Доставено', en: 'Delivered' },
  bounced: { bg: 'Върнато', en: 'Bounced' },
  complained: { bg: 'Оплакване за спам', en: 'Spam complaint' },
  failed: { bg: 'Неуспешно', en: 'Failed' },
}

/** One person: why they are in or out, how that came about, and what they were sent. */
export default async function SubscriberPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org, id } = await params
  const c = await educationContext(org)
  const { t, organization, db, settings } = c
  const locale = organization.locale
  const now = new Date().toISOString()
  const base = `/o/${organization.slug}/education`

  const { data } = await db.from('newsletter_subscriber_state').select('*').eq('organization_id', organization.id).eq('id', id).maybeSingle()
  const s = data as SubscriberState | null
  if (!s) notFound()

  const [issues, { data: events }, { data: stops }, { data: sent }] = await Promise.all([
    listIssues(db, organization.id),
    db.from('newsletter_permission_events').select('*').eq('organization_id', organization.id).eq('subscriber_id', id).order('occurred_at', { ascending: false }).limit(50),
    db.from('newsletter_suppressions').select('*').eq('organization_id', organization.id).eq('email_hash', s.email_hash).order('created_at', { ascending: false }).limit(20),
    db.from('newsletter_deliveries').select('*').eq('organization_id', organization.id).eq('email_hash', s.email_hash).order('queued_at', { ascending: false }).limit(60),
  ])
  const next: IssueRow | null = issues.filter((i) => i.status === 'scheduled').sort((a, b) => (a.send_at ?? '').localeCompare(b.send_at ?? ''))[0] ?? null
  const sendAt = plannedSendAt(next ?? { send_at: null }, settings, organization, now)
  const decision = decide(s, { locale: next?.locale ?? 'bg', send_at: sendAt }, false)
  const titleOf = new Map(issues.map((i) => [i.id, `№${i.number} · ${i.title}`]))
  const hidden = { org, subscriber_id: s.id }
  const stopped = s.status === 'unsubscribed' || s.status === 'suppressed'
  const when = (iso: string) => formatWhen(iso, organization.timezone, locale)

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href={`${base}/subscribers`} className="text-xs text-[var(--color-muted)] underline underline-offset-4">{t('Абонати', 'Subscribers')}</Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-lg font-medium tracking-tight">{s.email_normalized}</h1>
          <SubscriberTag status={s.status} locale={locale} />
        </div>
        {s.first_name ? <p className={MUTED}>{s.first_name}</p> : null}
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{decision.eligible ? t('Защо ще получи следващото издание', 'Why they will receive the next issue') : t('Защо няма да получи следващото издание', 'Why they will not receive the next issue')}</h2>
        <p className="mt-2 text-sm">
          <Tag tone={decision.eligible ? 'good' : 'quiet'}>{decision.eligible ? t('Включен', 'Included') : t('Изключен', 'Excluded')}</Tag> {REASON_LABELS[decision.reason][locale]}
        </p>
        <dl className="mt-4 grid gap-4 sm:grid-cols-3">
          <Fact label={t('Следващо издание', 'Next issue')}>
            {next ? titleOf.get(next.id) : t('Няма насрочено', 'None scheduled')}
            <br />
            <span className="text-xs text-[var(--color-muted)]">{when(sendAt)}</span>
          </Fact>
          <Fact label={t('Честота', 'Frequency')}>
            {s.frequency === 'weekly' ? t('Всяка седмица', 'Every week') : s.frequency === 'fortnightly' ? t('През седмица', 'Every other week') : t('Спрял временно', 'Paused')}
          </Fact>
          <Fact label={t('Връзка със запитване', 'Linked enquiry')}>
            {s.lead_id ? <Link href={`/o/${organization.slug}/leads/${s.lead_id}`} className={LINK}>{t('Виж запитването', 'See the enquiry')}</Link> : '—'}
            <br />
            <span className="text-xs text-[var(--color-muted)]">{t('Статусът му не влияе на абонамента', 'Its status has no effect on the subscription')}</span>
          </Fact>
        </dl>
      </div>

      {c.canWork ? (
        <div className="grid gap-6 lg:grid-cols-2">
          {s.status === 'review_required' ? (
            <div className={PANEL}>
              <h2 className="text-sm font-medium">{t('Запиши разрешение', 'Record a permission')}</h2>
              <ActionForm action={recordPermissionAction} hidden={hidden} className="mt-3 flex flex-col gap-3">
                <select name="permission" defaultValue="opt_in" className={INPUT} aria-label={t('Вид', 'Kind')}>
                  <option value="opt_in">{t('Човекът сам е поискал бюлетина', 'The person asked for the newsletter')}</option>
                  <option value="legal_basis_documented">{t('Друго основание (записва се, но не получава бюлетина)', 'Another basis (kept on file, does not receive the newsletter)')}</option>
                </select>
                <label className={LABEL}>
                  {t('Доказателство: кога, как и срещу какъв текст', 'Evidence: when, how and against what wording')}
                  <textarea name="evidence" rows={3} required minLength={10} maxLength={1000} className={INPUT} />
                </label>
                <button type="submit" className={`${PRIMARY} w-fit`}>{t('Запиши', 'Record')}</button>
              </ActionForm>
            </div>
          ) : null}

          {s.status === 'subscribed' || s.status === 'review_required' ? (
            <div className={PANEL}>
              <h2 className="text-sm font-medium">{t('Спри бюлетина за този човек', 'Stop the newsletter for this person')}</h2>
              <p className={`mt-1 ${MUTED}`}>{t('Влиза в сила веднага и важи, докато човек не го вдигне.', 'Takes effect at once and holds until a person lifts it.')}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <ActionForm action={stopSubscriberAction} hidden={{ ...hidden, reason: 'unsubscribed' }}>
                  <button type="submit" className={BUTTON}>{t('Човекът поиска да бъде отписан', 'The person asked to be unsubscribed')}</button>
                </ActionForm>
                <ActionForm action={stopSubscriberAction} hidden={{ ...hidden, reason: 'manual' }}>
                  <button type="submit" className={BUTTON}>{t('Решение на клиниката', "The clinic's decision")}</button>
                </ActionForm>
              </div>
            </div>
          ) : null}

          {stopped ? (
            <div className={PANEL}>
              <h2 className="text-sm font-medium">{t('Абонирай отново', 'Subscribe again')}</h2>
              <p className={`mt-1 ${MUTED}`}>{t('Само ако човекът сам е поискал отново.', 'Only if the person themselves asked again.')}</p>
              <ActionForm action={resubscribeAction} hidden={hidden} className="mt-3 flex flex-col gap-3">
                <label className={LABEL}>
                  {t('Доказателство: кога и как го поиска', 'Evidence: when and how they asked')}
                  <textarea name="evidence" rows={3} required minLength={10} maxLength={1000} className={INPUT} />
                </label>
                <button type="submit" className={`${BUTTON} w-fit`}>{t('Абонирай отново', 'Subscribe again')}</button>
              </ActionForm>
            </div>
          ) : null}

          {s.status === 'bounced' || s.status === 'complained' ? (
            <div className={PANEL}>
              <p className={MUTED}>
                {t(
                  'Адресът е върнал писмо като невалиден или е подал оплакване за спам. Такова спиране не се вдига от клиниката.',
                  'The address rejected a message as invalid or filed a spam complaint. This kind of stop is not lifted by the clinic.',
                )}
              </p>
            </div>
          ) : null}

          <div className={PANEL}>
            <h2 className="text-sm font-medium">{t('Честота', 'Frequency')}</h2>
            <ActionForm action={setFrequencyAction} hidden={hidden} className="mt-3 flex flex-wrap items-end gap-2">
              <select name="frequency" defaultValue={s.frequency} className={INPUT} aria-label={t('Честота', 'Frequency')}>
                <option value="weekly">{t('Всяка седмица', 'Every week')}</option>
                <option value="fortnightly">{t('През седмица', 'Every other week')}</option>
                <option value="paused">{t('Временно спрян', 'Paused')}</option>
              </select>
              <button type="submit" className={BUTTON}>{t('Запази', 'Save')}</button>
            </ActionForm>
          </div>

          {c.isOwner ? (
            <div className={PANEL}>
              <h2 className="text-sm font-medium">{t('Изтрий абоната', 'Erase the subscriber')}</h2>
              <p className={`mt-1 ${MUTED}`}>
                {t(
                  'Изтрива адреса, името и историята на разрешенията. Ако адресът е бил спрян, спирането остава като нечетим отпечатък, за да не бъде добавен отново по погрешка.',
                  'Erases the address, the name and the permission history. If the address had been stopped, the stop stays as an unreadable fingerprint, so it cannot be added back by mistake.',
                )}
              </p>
              <ActionForm action={eraseSubscriberAction} hidden={{ ...hidden, then: `${base}/subscribers` }} className="mt-3 flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" name="confirm" value="yes" required /> {t('Разбирам, че е окончателно', 'I understand this is permanent')}
                </label>
                <button type="submit" className={BUTTON}>{t('Изтрий', 'Erase')}</button>
              </ActionForm>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t('История на разрешенията', 'Permission history')}</h2>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>{t('Кога', 'When')}</th>
                <th className={TH}>{t('Какво', 'What')}</th>
                <th className={TH}>{t('Източник', 'Source')}</th>
                <th className={TH}>{t('Доказателство', 'Evidence')}</th>
              </tr>
            </thead>
            <tbody>
              {((events ?? []) as { id: string; event_type: string; source: string; source_form: string | null; evidence: string | null; consent_text_version: string | null; occurred_at: string }[]).map((e) => (
                <tr key={e.id}>
                  <td className={TD}>{when(e.occurred_at)}</td>
                  <td className={TD}>{EVENT[e.event_type]?.[locale] ?? e.event_type}</td>
                  <td className={TD}>
                    {SOURCE[e.source]?.[locale] ?? e.source}
                    {e.source_form ? <p className="text-xs text-[var(--color-muted)]">{e.source_form}</p> : null}
                  </td>
                  <td className={TD}>
                    {e.event_type === 'review_required' ? '—' : e.evidence ?? '—'}
                    {e.consent_text_version ? <p className="text-xs text-[var(--color-muted)]">{t('Версия на текста', 'Wording version')}: {e.consent_text_version}</p> : null}
                  </td>
                </tr>
              ))}
              {((stops ?? []) as { id: string; reason: string; source: string; created_at: string; lifted_at: string | null }[]).map((x) => (
                <tr key={x.id}>
                  <td className={TD}>{when(x.created_at)}</td>
                  <td className={TD}>
                    {t('Спиране', 'Stop')}: {x.reason === 'hard_bounce' ? t('невалиден адрес', 'address bounced') : x.reason === 'complaint' ? t('оплакване за спам', 'spam complaint') : x.reason === 'unsubscribed' ? t('отписване', 'unsubscribed') : x.reason === 'manual' ? t('решение на клиниката', "the clinic's decision") : t('не търсете', 'do not contact')}
                    {x.lifted_at ? <p className="text-xs text-[var(--color-muted)]">{t('Вдигнато на', 'Lifted on')} {when(x.lifted_at)}</p> : null}
                  </td>
                  <td className={TD}>{SOURCE[x.source]?.[locale] ?? x.source}</td>
                  <td className={TD}>—</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t('Изпратени имейли', 'E-mails sent')}</h2>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>{t('Кога', 'When')}</th>
                <th className={TH}>{t('Издание', 'Issue')}</th>
                <th className={TH}>{t('Състояние', 'State')}</th>
              </tr>
            </thead>
            <tbody>
              {((sent ?? []) as DeliveryRow[]).map((d) => (
                <tr key={d.id}>
                  <td className={TD}>{when(d.queued_at)}</td>
                  <td className={TD}><Link href={`${base}/activity/${d.id}`} className={LINK}>{titleOf.get(d.issue_id) ?? d.subject}</Link> <span className="text-xs text-[var(--color-muted)]">v{d.issue_version}</span></td>
                  <td className={TD}>{DELIVERY[d.status]?.[locale] ?? d.status}</td>
                </tr>
              ))}
              {(sent ?? []).length === 0 ? <tr><td className={TD} colSpan={3}>{t('Още не му е изпращано нищо.', 'Nothing has been sent to them yet.')}</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
