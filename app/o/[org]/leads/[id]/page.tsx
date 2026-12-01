import { randomUUID } from 'node:crypto'
import { Fragment } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { StatusBadge } from '@/components/StatusBadge'
import { canManageOrg, canVoidSale, requireOrgMember } from '@/lib/auth'
import { utcIsoToZonedLocalInput } from '@/lib/datetime'
import { formatMoney } from '@/lib/money'
import { activeRevenueMinor, isActiveSale, isWonWithoutSale } from '@/lib/sales'
import { ALL_STATUSES, APPOINTMENT_STATUS_BG, STATUS_BG, STATUS_EN, nextStage } from '@/lib/pipeline'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Appointment, Lead, LeadNote, LeadStatusHistory, Sale } from '@/lib/types'
import { LeadEraser } from '@/components/LeadEraser'
import {
  addLeadNote,
  createAppointment,
  deleteLeadNote,
  recordSale,
  updateAppointmentStatus,
  updateLeadStatus,
  voidSale,
} from '../actions'

// Server Actions on this page send conversions to Meta (inline or in after()),
// and an action runs under its page's duration limit. See app/api/v1/outcomes.
export const maxDuration = 60

export const dynamic = 'force-dynamic'

export default async function LeadDetailPage({
  params,
}: {
  params: Promise<{ org: string; id: string }>
}) {
  const { org, id } = await params
  const context = await requireOrgMember(org)
  const { organization } = context
  const en = organization.locale === 'en'
  const t = (bg: string, english: string) => en ? english : bg
  const statuses = en ? STATUS_EN : STATUS_BG
  const appointmentStatuses = en ? { scheduled: 'Scheduled', attended: 'Attended', no_show: 'No show', cancelled: 'Cancelled' } : APPOINTMENT_STATUS_BG
  const date = (iso: string, zone: string) => new Intl.DateTimeFormat(organization.locale, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
  const canManage = canManageOrg(context)
  const canVoid = canVoidSale(context)
  const supabase = await createSupabaseServerClient()

  const { data: leadRow } = await supabase
    .from('leads')
    .select('*')
    .eq('id', id)
    .eq('organization_id', organization.id)
    .maybeSingle()
  if (!leadRow) notFound()
  const lead = leadRow as Lead

  const [{ data: historyRows }, { data: appointmentRows }, { data: saleRows }] =
    await Promise.all([
      supabase
        .from('lead_status_history')
        .select('*')
        .eq('lead_id', lead.id)
        .order('created_at', { ascending: false }),
      supabase
        .from('appointments')
        .select('*')
        .eq('lead_id', lead.id)
        .order('scheduled_at', { ascending: false }),
      supabase
        .from('sales')
        .select('*')
        .eq('lead_id', lead.id)
        .order('occurred_at', { ascending: false }),
    ])

  // The agency's own working notes. Only a platform admin is shown them (RLS
  // enforces it too), so for a clinic user this is never even queried.
  const isAdmin = Boolean(context.session.profile?.is_platform_admin)
  let notes: LeadNote[] = []
  const authors = new Map<string, string>()
  if (isAdmin) {
    const { data: noteRows } = await supabase
      .from('lead_notes')
      .select('*')
      .eq('lead_id', lead.id)
      .order('created_at', { ascending: false })
    notes = (noteRows ?? []) as LeadNote[]
    const authorIds = [...new Set(notes.map((n) => n.created_by).filter((v): v is string => Boolean(v)))]
    if (authorIds.length) {
      const { data: people } = await supabase
        .from('profiles')
        .select('id, email, full_name')
        .in('id', authorIds)
      for (const person of people ?? []) authors.set(person.id, person.full_name || person.email || '')
    }
  }

  // Off by default, per client. An error (table not migrated yet) reads as off.
  const { data: followups } = await supabase
    .from('followup_settings')
    .select('enabled')
    .eq('organization_id', organization.id)
    .maybeSingle()

  const history = (historyRows ?? []) as LeadStatusHistory[]
  const appointments = (appointmentRows ?? []) as Appointment[]
  const sales = (saleRows ?? []) as Sale[]
  const revenueMinor = activeRevenueMinor(sales)
  // Won with no active sale: allowed (the amount may still be pending), but
  // shown as missing revenue, never as if revenue existed.
  const wonWithoutSale = isWonWithoutSale(lead.status, sales)
  // One key per render of the sale form; see saleFormKey in lib/sales.ts.
  const saleFormKey = randomUUID()
  const suggested = nextStage(lead.status)
  const tz = organization.timezone
  const saleDateMax = utcIsoToZonedLocalInput(new Date().toISOString(), tz) ?? undefined
  const campaign = [lead.utm_source, lead.utm_campaign].filter(Boolean).join(' · ')

  /*
   * Answers the landing page collected, if it collected any.
   *
   * Rendered generically on purpose. The platform does not model any one
   * client's questionnaire, so the key is humanised rather than translated and
   * the value is shown as the page stored it - which is why the landing page
   * stores the label a visitor read rather than an option code.
   *
   * `quiz_score` is dropped: it is a routing number for `priority`, and showing
   * a bare figure next to a patient invites it being read as an assessment of
   * them.
   */
  const qualification = Object.entries(
    (lead.qualification ?? {}) as Record<string, string>,
  ).filter(([key]) => key !== 'quiz_score' && key !== 'quiz_source' && key !== 'chat_summary')
  // An enquiry made through the chat assistant carries a short note written
  // for whoever rings the patient. It is shown on its own, above the answers,
  // because it is the first thing that person needs to read.
  const viaChat = lead.source === 'chatbot'
  const chatSummary = viaChat ? (lead.qualification?.chat_summary ?? null) : null
  const humanise = (key: string) =>
    key.replace(/_/g, ' ').replace(/^./, (character) => character.toUpperCase())

  return (
    <section className="flex flex-col gap-8">
      <div>
        <Link
          href={`/o/${org}/leads`}
          className="text-xs text-[var(--color-muted)] underline underline-offset-4"
        >
          {t('Всички запитвания', 'All enquiries')}
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-lg font-medium tracking-tight">{lead.name}</h1>
          <StatusBadge status={lead.status} locale={organization.locale} />
          {followups?.enabled ? (
            <Link
              href={`/o/${org}/follow-ups/${lead.id}`}
              className="text-xs underline underline-offset-4"
            >
              {t('Проследяване', 'Follow-up')}
            </Link>
          ) : null}
        </div>
        <p className="mt-1 text-sm text-[var(--color-muted)]">
          {t('Получено', 'Received')} {date(lead.created_at, tz)}
        </p>
      </div>

      <div className="grid gap-8 md:grid-cols-[1fr_20rem]">
        <div className="flex flex-col gap-8">
          <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
            <h2 className="text-sm font-medium">{t('Контакт', 'Contact')}</h2>
            <dl className="mt-3 grid grid-cols-[9rem_1fr] gap-y-2 text-sm">
              <dt className="text-[var(--color-muted)]">{t('Телефон', 'Phone')}</dt>
              <dd>
                <a href={`tel:${lead.phone_e164}`} className="underline underline-offset-4">
                  {lead.phone_e164}
                </a>
              </dd>
              <dt className="text-[var(--color-muted)]">{t('Имейл', 'Email')}</dt>
              <dd className="break-all">{lead.email ?? '—'}</dd>
              <dt className="text-[var(--color-muted)]">{t('Кампания', 'Campaign')}</dt>
              <dd>{campaign || t('Директно', 'Direct')}</dd>
              <dt className="text-[var(--color-muted)]">{t('Начин на запитване', 'Enquiry made via')}</dt>
              <dd>{viaChat ? t('Чат асистент', 'Chat assistant') : t('Формуляр на страницата', 'Page form')}</dd>
              <dt className="text-[var(--color-muted)]">{t('Страница', 'Page')}</dt>
              <dd className="break-all">{lead.landing_page ?? '—'}</dd>
              <dt className="text-[var(--color-muted)]">{t('Маркетинг съгласие', 'Marketing consent')}</dt>
              <dd>{lead.consent_marketing ? t('Да', 'Yes') : t('Не', 'No')}</dd>
              {lead.booking_note ? (
                <>
                  <dt className="text-[var(--color-muted)]">{t('Бележка от обаждането', 'Note from the call')}</dt>
                  <dd className="whitespace-pre-wrap break-words">{lead.booking_note}</dd>
                </>
              ) : null}
              {lead.clinic_alerted_at ? (
                <>
                  <dt className="text-[var(--color-muted)]">{t('Клиниката е уведомена', 'Clinic alerted')}</dt>
                  <dd>{date(lead.clinic_alerted_at, tz)}</dd>
                </>
              ) : null}
            </dl>
          </div>

          {chatSummary ? (
            <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
              <h2 className="text-sm font-medium">{t('Резюме от чат асистента', 'Chat assistant summary')}</h2>
              <p className="mt-3 whitespace-pre-wrap break-words text-sm">{chatSummary}</p>
              <p className="mt-3 text-xs text-[var(--color-muted)]">
                {t(
                  'Написано автоматично от разговора. Не е клинична преценка - потвърдете с пациента.',
                  'Written automatically from the conversation. Not a clinical assessment - confirm with the patient.',
                )}
              </p>
            </div>
          ) : null}

          {qualification.length > 0 && (
            <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
              <h2 className="text-sm font-medium">{t('Отговори от формата', 'Form answers')}</h2>
              <dl className="mt-3 grid grid-cols-[12rem_1fr] gap-y-2 text-sm">
                {qualification.map(([key, value]) => (
                  <Fragment key={key}>
                    <dt className="text-[var(--color-muted)]">{humanise(key)}</dt>
                    <dd className="break-words">{value}</dd>
                  </Fragment>
                ))}
              </dl>
              <p className="mt-3 text-xs text-[var(--color-muted)]">
                {t(
                  'Дадени доброволно от пациента. Не се изпращат към рекламни платформи.',
                  'Given voluntarily by the patient. Never sent to ad platforms.',
                )}
              </p>
            </div>
          )}

          <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
            <h2 className="text-sm font-medium">{t('Часове', 'Appointments')}</h2>

            {appointments.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--color-muted)]">{t('Няма насрочен час.', 'No appointments scheduled.')}</p>
            ) : (
              <ul className="mt-3 flex flex-col gap-3">
                {appointments.map((appointment) => (
                  <li
                    key={appointment.id}
                    className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-line)] pb-3 last:border-0 last:pb-0"
                  >
                    <div className="text-sm">
                      <p>{date(appointment.scheduled_at, tz)}</p>
                      <p className="text-xs text-[var(--color-muted)]">
                        {appointmentStatuses[appointment.status]}
                        {appointment.note ? ` · ${appointment.note}` : ''}
                      </p>
                    </div>
                    {appointment.status === 'scheduled' && canManage ? (
                      <div className="flex flex-wrap gap-2">
                        {(['attended', 'no_show', 'cancelled'] as const).map((next) => (
                          <form action={updateAppointmentStatus} key={next}>
                            <input type="hidden" name="org" value={org} />
                            <input type="hidden" name="lead_id" value={lead.id} />
                            <input type="hidden" name="appointment_id" value={appointment.id} />
                            <input type="hidden" name="status" value={next} />
                            <button
                              type="submit"
                              className="rounded border border-[var(--color-line)] px-2 py-1 text-xs"
                            >
                              {appointmentStatuses[next]}
                            </button>
                          </form>
                        ))}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}

            {canManage ? (
              <form action={createAppointment} className="mt-5 flex flex-wrap items-end gap-3">
                <input type="hidden" name="org" value={org} />
                <input type="hidden" name="lead_id" value={lead.id} />
                <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
                  {t('Дата и час', 'Date and time')}
                  <input
                    type="datetime-local"
                    name="scheduled_at"
                    required
                    className="rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                  />
                </label>
                <label className="flex flex-1 flex-col gap-1 text-xs text-[var(--color-muted)]">
                  {t('Бележка', 'Note')}
                  <input
                    type="text"
                    name="note"
                    className="w-full rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                  />
                </label>
                <button
                  type="submit"
                  className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white"
                >
                  {t('Насрочи час', 'Schedule appointment')}
                </button>
              </form>
            ) : null}
          </div>

          <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-medium">{t('Приход', 'Revenue')}</h2>
              {revenueMinor > 0 ? (
                <p className="text-lg font-medium tabular-nums">
                  {formatMoney(revenueMinor, organization.currency, organization.locale)}
                </p>
              ) : (
                <p className="text-sm text-[var(--color-muted)]">
                  {t('Няма записан приход', 'No revenue recorded')}
                </p>
              )}
            </div>

            {wonWithoutSale ? (
              <p
                className="mt-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
                data-testid="won-without-sale"
              >
                {t(
                  'Спечелен, но без записана продажба: приходът липсва и не се отчита. Запишете продажбата по-долу, когато сумата е известна.',
                  'Won, but no sale recorded: revenue is missing and not counted. Record the sale below once the amount is known.',
                )}
              </p>
            ) : null}

            {sales.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--color-muted)]">
                {t('Няма записана продажба.', 'No sales recorded.')}
              </p>
            ) : (
              <ul className="mt-3 flex flex-col gap-2 text-sm">
                {sales.map((sale) => (
                  <li
                    key={sale.id}
                    className="flex flex-col gap-1 border-b border-[var(--color-line)] pb-2 last:border-0 last:pb-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="text-[var(--color-muted)]">
                        {date(sale.occurred_at, tz)}
                        {sale.note ? ` · ${sale.note}` : ''}
                      </span>
                      <span className={`tabular-nums ${isActiveSale(sale) ? '' : 'text-[var(--color-muted)] line-through'}`}>
                        {formatMoney(sale.amount_minor, sale.currency, organization.locale)}
                      </span>
                    </div>
                    {!isActiveSale(sale) ? (
                      <p className="text-xs text-[var(--color-muted)]">
                        {t('Анулирана', 'Voided')} {sale.voided_at ? date(sale.voided_at, tz) : ''}: {sale.void_reason}.{' '}
                        {t('Не се брои в прихода.', 'Not counted as revenue.')}
                      </p>
                    ) : canVoid ? (
                      <details className="text-xs text-[var(--color-muted)]">
                        <summary className="cursor-pointer">{t('Грешна продажба? Анулирайте я', 'Wrong sale? Void it')}</summary>
                        <form action={voidSale} className="mt-2 flex flex-wrap items-end gap-2">
                          <input type="hidden" name="org" value={org} />
                          <input type="hidden" name="lead_id" value={lead.id} />
                          <input type="hidden" name="sale_id" value={sale.id} />
                          <label className="flex flex-1 flex-col gap-1">
                            {t('Причина (остава записана)', 'Reason (kept on record)')}
                            <input
                              type="text"
                              name="reason"
                              required
                              minLength={3}
                              maxLength={500}
                              className="w-full rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                            />
                          </label>
                          <button type="submit" className="rounded border border-[var(--color-line)] px-3 py-1.5 text-sm text-[var(--color-ink)]">
                            {t('Анулирай', 'Void')}
                          </button>
                        </form>
                        <p className="mt-2 leading-relaxed">
                          {t(
                            'Продажбата остава видима, но не се брои. След това запишете вярната сума като нова продажба. Ако Meta вече е получила покупката, тя остава при Meta.',
                            'The sale stays visible but stops counting. Then record the right amount as a new sale. If Meta has already received the purchase, it stays with Meta.',
                          )}
                        </p>
                      </details>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}

            {canManage ? (
              <form action={recordSale} id="record-sale" className="mt-5 flex flex-wrap items-end gap-3">
                <input type="hidden" name="org" value={org} />
                <input type="hidden" name="lead_id" value={lead.id} />
                <input type="hidden" name="idempotency_key" value={saleFormKey} />
                <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
                  {t('Стойност', 'Value')} ({organization.currency})
                  <input
                    type="text"
                    name="amount"
                    inputMode="decimal"
                    placeholder="4000"
                    required
                    className="w-32 rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
                  {t('Дата на продажбата', 'Sale date')}
                  <input
                    type="datetime-local"
                    name="occurred_at"
                    max={saleDateMax}
                    aria-describedby="sale-date-help"
                    className="rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                  />
                  <span id="sale-date-help" className="max-w-56 leading-relaxed">
                    {t('Оставете празно за текущия момент. Бъдещи дати не са позволени.', 'Leave blank for now. Future dates are not allowed.')}
                  </span>
                </label>
                <label className="flex flex-1 flex-col gap-1 text-xs text-[var(--color-muted)]">
                  {t('Бележка', 'Note')}
                  <input
                    type="text"
                    name="note"
                    className="w-full rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                  />
                </label>
                <button
                  type="submit"
                  className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white"
                >
                  {t('Запиши продажба', 'Record sale')}
                </button>
              </form>
            ) : null}
          </div>

          {isAdmin ? (
            <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5" data-testid="lead-notes">
              <h2 className="text-sm font-medium">{t('Вътрешни бележки', 'Internal notes')}</h2>
              <p className="mt-1 text-xs text-[var(--color-muted)]">
                {t(
                  'Само за екипа на Clear Advance. Не се виждат от клиниката и не се изпращат никъде.',
                  'For the Clear Advance team only. The clinic cannot see these and nothing is sent anywhere.',
                )}
              </p>

              <form action={addLeadNote} className="mt-4 flex flex-col gap-2">
                <input type="hidden" name="org" value={org} />
                <input type="hidden" name="lead_id" value={lead.id} />
                <textarea
                  name="body"
                  rows={3}
                  maxLength={2000}
                  required
                  placeholder={t('напр. Звънях, чакам обратно обаждане', 'e.g. Tried to call, waiting for a call back')}
                  className="w-full rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                />
                <button
                  type="submit"
                  className="self-start rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white"
                >
                  {t('Добави бележка', 'Add note')}
                </button>
              </form>

              {notes.length === 0 ? (
                <p className="mt-4 text-sm text-[var(--color-muted)]">{t('Още няма бележки.', 'No notes yet.')}</p>
              ) : (
                <ul className="mt-4 flex flex-col gap-3">
                  {notes.map((note) => (
                    <li
                      key={note.id}
                      className="border-b border-[var(--color-line)] pb-3 text-sm last:border-0 last:pb-0"
                    >
                      <p className="whitespace-pre-wrap break-words">{note.body}</p>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-muted)]">
                        <span>
                          {date(note.created_at, tz)}
                          {note.created_by && authors.get(note.created_by) ? ` · ${authors.get(note.created_by)}` : ''}
                        </span>
                        <form action={deleteLeadNote}>
                          <input type="hidden" name="org" value={org} />
                          <input type="hidden" name="lead_id" value={lead.id} />
                          <input type="hidden" name="note_id" value={note.id} />
                          <button type="submit" className="underline underline-offset-4">
                            {t('Изтрий', 'Delete')}
                          </button>
                        </form>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
            {context.session.profile?.is_platform_admin ? (
              <div className="mb-6">
                <LeadEraser
                  orgSlug={org}
                  leadId={lead.id}
                  leadName={lead.name}
                  english={en}
                />
              </div>
            ) : null}

            <h2 className="text-sm font-medium">{t('История', 'History')}</h2>
            <ol className="mt-3 flex flex-col gap-2 text-sm">
              {history.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-center gap-2">
                  <span className="text-xs tabular-nums text-[var(--color-muted)]">
                    {date(entry.created_at, tz)}
                  </span>
                  <span>
                    {entry.from_status
                      ? `${statuses[entry.from_status]} → ${statuses[entry.to_status]}`
                      : `${t('Създадено', 'Created')} · ${statuses[entry.to_status]}`}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <aside className="flex h-fit flex-col gap-4 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5">
          <h2 className="text-sm font-medium">{t('Етап', 'Stage')}</h2>

          {wonWithoutSale ? (
            <p className="text-xs text-amber-900">
              {t('Спечелен без записана продажба.', 'Won without a recorded sale.')}{' '}
              {canManage ? (
                <a href="#record-sale" className="underline underline-offset-2">
                  {t('Запишете продажбата', 'Record the sale')}
                </a>
              ) : null}
            </p>
          ) : null}

          {!canManage ? (
            <p className="text-sm text-[var(--color-muted)]">
              {t('Имате достъп само за преглед.', 'You have read-only access.')}
            </p>
          ) : suggested ? (
            <form action={updateLeadStatus}>
              <input type="hidden" name="org" value={org} />
              <input type="hidden" name="lead_id" value={lead.id} />
              <input type="hidden" name="status" value={suggested} />
              {suggested === 'qualified' ? (
                <label className="mb-2 block text-xs text-[var(--color-muted)]">
                  {t('Бележка от обаждането (влиза в имейла към клиниката)', 'Note from the call (included in the clinic email)')}
                  <textarea
                    name="booking_note"
                    rows={3}
                    maxLength={1000}
                    className="mt-1 w-full rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                  />
                </label>
              ) : null}
              <button
                type="submit"
                className="w-full rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white"
              >
                {t('Премести в', 'Move to')} {statuses[suggested]}
              </button>
            </form>
          ) : null}

          {canManage ? (
            <form action={updateLeadStatus} className="flex flex-col gap-2">
              <input type="hidden" name="org" value={org} />
              <input type="hidden" name="lead_id" value={lead.id} />
              <label className="text-xs text-[var(--color-muted)]">
                {t('Или изберете етап', 'Or choose a stage')}
                <select
                  name="status"
                  defaultValue={lead.status}
                  className="mt-1 w-full rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                >
                  {ALL_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {statuses[status]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-[var(--color-muted)]">
                {t('Бележка от обаждането — използва се при „Квалифициран“', 'Note from the call — used when the stage is Qualified')}
                <textarea
                  name="booking_note"
                  rows={2}
                  maxLength={1000}
                  className="mt-1 w-full rounded border border-[var(--color-line)] px-2 py-1.5 text-sm text-[var(--color-ink)]"
                />
              </label>
              <button
                type="submit"
                className="rounded border border-[var(--color-line)] px-3 py-1.5 text-sm"
              >
                {t('Запази', 'Save')}
              </button>
            </form>
          ) : null}
        </aside>
      </div>
    </section>
  )
}
