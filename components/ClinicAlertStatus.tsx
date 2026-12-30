'use client'

import { useEffect, useRef, useState } from 'react'
import { isProblem, isSettled } from '@/lib/alert-delivery'
import { clinicAlertStatus, type ClinicAlertView } from '@/app/o/[org]/leads/actions'

/**
 * Whether the "ready to book" email reached the clinic, kept current without a
 * reload.
 *
 * After a lead is moved to Qualified the email is sent a moment after the page
 * returns, and the mail provider reports what became of it some seconds later.
 * This asks every few seconds while the outcome is open and stops as soon as it
 * is known, or after a few minutes (a delivery that slow is shown as still
 * waiting; reloading the page asks again).
 *
 * The wording keeps to what is known: "delivered" means the clinic's mail server
 * accepted the message, not that someone read it.
 */

const EVERY_MS = 4000
const GIVE_UP_AFTER_MS = 5 * 60 * 1000

export function ClinicAlertStatus({ org, leadId, initial, expecting, locale, timeZone, fallbackTo }: {
  org: string
  leadId: string
  initial: ClinicAlertView
  /** The lead is Qualified and the clinic has an alert address: an email is, or is about to be, on its way. */
  expecting: boolean
  locale: 'bg' | 'en'
  timeZone: string
  /** The organisation's alert address, shown when the alert itself did not record one. */
  fallbackTo: string | null
}) {
  const [view, setView] = useState(initial)
  const [live, setLive] = useState(false)
  const started = useRef(0)
  const en = locale === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)

  // Open = something can still change: not sent yet although expected, or sent and not settled.
  const open = view.alerted_at ? view.followable && !isSettled(view.status) : expecting

  useEffect(() => {
    if (!open) { setLive(false); return }
    if (!started.current) started.current = Date.now()
    setLive(true)
    let stop = false
    const tick = async () => {
      if (stop || document.hidden) return
      if (Date.now() - started.current > GIVE_UP_AFTER_MS) { setLive(false); return }
      try {
        const next = await clinicAlertStatus(org, leadId)
        if (!stop && next) setView(next)
      } catch {
        /* a failed check changes nothing; the next one tries again */
      }
    }
    const timer = setInterval(tick, EVERY_MS)
    void tick()
    return () => { stop = true; clearInterval(timer) }
  }, [open, org, leadId])

  const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '')
  const to = view.to ?? fallbackTo

  if (!view.alerted_at) {
    if (!expecting) return null
    return (
      <>
        <dt className="text-[var(--color-muted)]">{t('Имейл до клиниката', 'Email to the clinic')}</dt>
        <dd data-testid="clinic-alert" data-state="pending" aria-live="polite">
          <Dot tone="wait" pulse={live} /> {live ? t('Изпраща се…', 'Sending…') : t('Все още не е изпратен. Запазете етапа отново, за да опитате пак.', 'Not sent yet. Save the stage again to retry.')}
        </dd>
      </>
    )
  }

  const s = view.status
  const label = !view.followable
    ? t('Изпратен (доставката не се проследява за този имейл)', 'Sent (delivery is not tracked for this email)')
    : s === 'delivered' ? t('Доставен в пощата на клиниката', "Delivered to the clinic's mailbox")
    : s === 'opened' ? t('Отворен', 'Opened')
    : s === 'bounced' ? t('Недоставен — адресът върна писмото', 'Not delivered — the address rejected it')
    : s === 'complained' ? t('Отбелязан като спам от получателя', 'Marked as spam by the recipient')
    : s === 'failed' ? t('Неуспешно изпращане', 'Sending failed')
    : s === 'delayed' ? t('Забавен — пощенският сървър още не го е приел', 'Delayed — the mail server has not accepted it yet')
    : t('Изпратен — чака се потвърждение за доставка', 'Sent — waiting for delivery confirmation')
  const tone = !view.followable ? 'wait' : isProblem(s) ? 'bad' : s === 'delivered' || s === 'opened' ? 'good' : 'wait'

  return (
    <>
      <dt className="text-[var(--color-muted)]">{t('Имейл до клиниката', 'Email to the clinic')}</dt>
      <dd data-testid="clinic-alert" data-state={view.followable ? s ?? 'sent' : 'untracked'} aria-live="polite">
        <span className={tone === 'bad' ? 'font-medium text-red-700' : tone === 'good' ? 'font-medium text-green-700' : ''}>
          <Dot tone={tone} pulse={live && tone === 'wait'} /> {label}
        </span>
        <span className="block text-xs text-[var(--color-muted)]">
          {to ? <span className="break-all">{to} · </span> : null}
          {t('изпратен', 'sent')} {when(view.alerted_at)}
          {view.followable && view.status_at && s && s !== 'sent' ? ` · ${t('последно състояние', 'last update')} ${when(view.status_at)}` : ''}
        </span>
        {isProblem(s) ? (
          <span className="mt-1 block text-xs text-red-700">
            {t('Клиниката не е получила имейла. Обадете се или проверете адреса в настройките на клиента.', 'The clinic did not receive the email. Ring them, or check the address in the client settings.')}
          </span>
        ) : s === 'delivered' ? (
          <span className="mt-1 block text-xs text-[var(--color-muted)]">
            {t('Приет от пощенския сървър на клиниката. Това не показва дали е прочетен.', "Accepted by the clinic's mail server. This does not show whether it was read.")}
          </span>
        ) : null}
      </dd>
    </>
  )
}

function Dot({ tone, pulse }: { tone: 'good' | 'bad' | 'wait'; pulse: boolean }) {
  const colour = tone === 'good' ? 'bg-green-600' : tone === 'bad' ? 'bg-red-600' : 'bg-amber-500'
  return <span aria-hidden className={`mr-1 inline-block h-2 w-2 rounded-full align-middle ${colour} ${pulse ? 'animate-pulse' : ''}`} />
}
