import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/followups/ActionForm'
import { BUTTON, INPUT, LABEL, MUTED, PANEL, PRIMARY } from '@/components/followups/styles'
import { canManageOrg, requireOrgMember } from '@/lib/auth'
import { FU_PURPOSES, FU_REASONS, localDate, needsOutcome, reasonLabel, stageLabel, taskLabel } from '@/lib/followups/domain'
import { reconcile } from '@/lib/followups/engine'
import { SKIP_LABELS, type SkipCode } from '@/lib/followups/sequences'
import { isSuppressed, loadState, permissionsOf } from '@/lib/followups/store'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import {
  addTask,
  closeLead,
  closeTask,
  resumeAutomation,
  saveAttendance,
  saveConsent,
  saveFlag,
  saveOptOut,
  saveOutcome,
  saveReply,
} from '../actions'

export const dynamic = 'force-dynamic'

/**
 * One lead, from the follow-up side: where it stands, what the clinic recorded
 * after the consultation, what may be sent to this person and what has been.
 *
 * Booked, attended and sold stay on the lead page, where they always were.
 * This page adds only what that one cannot say.
 */
export default async function FollowupLeadPage({ params }: { params: Promise<{ org: string; lead: string }> }) {
  const { org, lead: leadId } = await params
  const context = await requireOrgMember(org)
  const { organization } = context
  const locale = organization.locale
  const en = locale === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)
  const canManage = canManageOrg(context)
  const supabase = await createSupabaseServerClient()
  const now = new Date().toISOString()
  const today = localDate(now, organization.timezone)
  const when = (iso: string) => new Intl.DateTimeFormat(en ? 'en-GB' : 'bg-BG', { timeZone: organization.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))

  const { data: person } = await supabase.from('leads').select('id, name, email, consent_marketing').eq('organization_id', organization.id).eq('id', leadId).maybeSingle()
  if (!person) notFound()

  if (canManage) {
    try {
      await reconcile(supabase, organization.id, { userId: context.session.id, source: 'staff' }, now, { leadId })
    } catch (err) {
      console.error('[followups] reconcile failed', { organization: organization.slug, lead: leadId }, err instanceof Error ? err.message : err)
    }
  }
  const row = await loadState(supabase, organization.id, leadId)
  if (!row) notFound()

  const scoped = (table: string) => supabase.from(table).select('*').eq('organization_id', organization.id).eq('lead_id', leadId)
  const [{ data: tasks }, { data: events }, { data: enrolments }, { data: actions }, { data: messages }, { data: sequences }, { data: replies }] = await Promise.all([
    scoped('followup_tasks').order('due_on', { ascending: true }).limit(50),
    scoped('followup_events').order('created_at', { ascending: false }).limit(60),
    scoped('followup_enrolments').order('created_at', { ascending: false }).limit(12),
    scoped('followup_actions').order('due_at', { ascending: true }).limit(100),
    scoped('followup_messages').order('created_at', { ascending: false }).limit(30),
    supabase.from('followup_sequences').select('id, name').eq('organization_id', organization.id),
    scoped('followup_inbound').eq('status', 'open').limit(5),
  ])
  const permissions = await permissionsOf(supabase, organization.id, row)
  const suppressed = await isSuppressed(supabase, organization.id, person.email)
  const sequenceName = new Map((sequences ?? []).map((s) => [s.id, s.name as string]))

  const hidden = { org, lead_id: leadId, version: row.version }
  const afterConsultation = ['consultation_attended', 'treatment_proposed', 'decision_pending', 'treatment_accepted', 'treatment_started'].includes(row.stage)
  const owesOutcome = needsOutcome(row, now)
  const awaitingAppointment = row.stage === 'consultation_booked' && row.appointment_status === 'scheduled' && row.appointment_id
  const skip = (code: string | null) => (code && code in SKIP_LABELS ? SKIP_LABELS[code as SkipCode][locale] : code ?? '')
  const openTasks = (tasks ?? []).filter((task) => task.status === 'open')
  const eventLabel: Record<string, string> = {
    tracked: t('Започнато проследяване', 'Tracking started'),
    stage: t('Промяна на етапа', 'Stage changed'),
    outcome: t('Отбелязан резултат', 'Outcome recorded'),
    correction: t('Корекция', 'Correction'),
    outcome_unconfirmed: t('Резултатът не е отбелязан', 'Outcome not recorded'),
    enrolled: t('Включване в поредица', 'Entered a sequence'),
    message: t('Изпратено съобщение', 'Message sent'),
    not_sent: t('Съобщение не беше изпратено', 'A message was not sent'),
    reply: t('Пациентът отговори', 'The patient replied'),
    reply_resolved: t('Отговорено на пациента', 'The patient was answered'),
    consent: t('Записано съгласие', 'Permission recorded'),
    opt_out: t('Отказ от съобщения', 'Opted out'),
    flag: t('Промяна на настройка', 'Setting changed'),
    resumed: t('Продължено проследяване', 'Follow-up resumed'),
    bounced: t('Имейлът е върнат', 'The e-mail bounced'),
    complained: t('Оплакване за спам', 'Spam complaint'),
  }

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href={`/o/${org}/leads/${leadId}`} className="text-xs text-[var(--color-muted)] underline underline-offset-4">
          {t('Към страницата на запитването (часове, продажба)', 'To the lead page (appointments, sale)')}
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-lg font-medium tracking-tight">{person.name}</h1>
          <span className="rounded border border-[var(--color-line)] px-2 py-0.5 text-xs">{stageLabel(row.stage, locale)}</span>
          {row.do_not_contact ? <span className="rounded border border-red-200 bg-red-50 px-2 py-0.5 text-xs text-red-900">{t('Не търсете', 'Do not contact')}</span> : null}
          {row.paused ? <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-900">{t('Спряно', 'Paused')}</span> : null}
          {row.awaiting_staff ? <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-900">{t('Чака отговор', 'Waiting for an answer')}</span> : null}
        </div>
        <p className={`mt-1 ${MUTED}`}>
          {row.reason ? `${reasonLabel(row.reason, locale)} · ` : ''}
          {row.callback_on ? `${t('контакт на', 'contact on')} ${row.callback_on} · ` : ''}
          {row.accepted_on ? `${t('прието на', 'accepted on')} ${row.accepted_on} · ` : ''}
          {row.started_on
            ? `${t('започнато на', 'started on')} ${row.started_on}`
            : row.stage === 'treatment_accepted'
              ? t('началото не е потвърдено', 'start not confirmed')
              : ''}
        </p>
      </div>

      {owesOutcome ? (
        <p className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {t(
            'Часът за консултация е минал и никой не е отбелязал какво се е случило. Докато това не стане, на този пациент не се изпраща нищо.',
            'The consultation time has passed and nobody recorded what happened. Until someone does, nothing is sent to this patient.',
          )}
        </p>
      ) : null}

      {canManage ? (
        <div className={PANEL}>
          <h2 className="text-sm font-medium">{t('Какво се случи', 'What happened')}</h2>

          {awaitingAppointment ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {([['attended', t('Яви се', 'Attended')], ['no_show', t('Не се яви', 'No show')], ['cancelled', t('Отказан час', 'Cancelled')]] as const).map(([status, label]) => (
                <ActionForm key={status} action={saveAttendance} hidden={{ org, lead_id: leadId, appointment_id: row.appointment_id!, status }}>
                  <button type="submit" className={BUTTON}>{label}</button>
                </ActionForm>
              ))}
            </div>
          ) : null}

          {!afterConsultation && !awaitingAppointment ? (
            <p className={`mt-2 ${MUTED}`}>
              {t(
                'Резултат от консултация се отбелязва, след като консултацията е проведена. Часовете се записват в страницата на запитването.',
                'An outcome is recorded once the consultation has taken place. Appointments are booked on the lead page.',
              )}
            </p>
          ) : null}

          {afterConsultation ? (
            <div className="mt-3 flex flex-col gap-4">
              <div className="flex flex-wrap items-end gap-3">
                {row.stage === 'consultation_attended' ? (
                  <ActionForm action={saveOutcome} hidden={{ ...hidden, to: 'treatment_proposed' }}>
                    <button type="submit" className={BUTTON}>{t('Предложено лечение', 'Treatment proposed')}</button>
                  </ActionForm>
                ) : null}
                {row.stage !== 'treatment_started' ? (
                  <ActionForm action={saveOutcome} hidden={{ ...hidden, to: 'treatment_started' }} className="flex flex-wrap items-end gap-2">
                    <label className={LABEL}>
                      {t('Дата на започване', 'Start date')}
                      <input type="date" name="on" defaultValue={today} max={today} className={INPUT} />
                    </label>
                    <button type="submit" className={BUTTON}>{t('Лечението започна', 'Treatment started')}</button>
                  </ActionForm>
                ) : null}
                {!['treatment_accepted', 'treatment_started'].includes(row.stage) ? (
                  <ActionForm action={saveOutcome} hidden={{ ...hidden, to: 'treatment_accepted' }}>
                    <button type="submit" className={BUTTON}>{t('Прие лечението', 'Accepted')}</button>
                  </ActionForm>
                ) : null}
              </div>

              {!['treatment_accepted', 'treatment_started'].includes(row.stage) ? (
                <ActionForm action={saveOutcome} hidden={{ ...hidden, to: 'decision_pending' }} className="flex flex-wrap items-end gap-3">
                  <label className={LABEL}>
                    {t('Обмисля — защо', 'Deciding — why')}
                    <select name="reason" defaultValue={row.reason ?? ''} required className={INPUT}>
                      <option value="" disabled>{t('Изберете причина', 'Choose a reason')}</option>
                      {FU_REASONS.map((reason) => (
                        <option key={reason.key} value={reason.key}>{reason[locale]}</option>
                      ))}
                    </select>
                  </label>
                  <label className={LABEL}>
                    {t('Да се свържем на (по желание)', 'Contact again on (optional)')}
                    <input type="date" name="callback_on" min={today} defaultValue={row.callback_on ?? ''} className={INPUT} />
                  </label>
                  <button type="submit" className={PRIMARY}>{t('Запиши', 'Save')}</button>
                </ActionForm>
              ) : null}

              <details>
                <summary className="cursor-pointer text-xs text-[var(--color-muted)]">{t('Корекция на грешен запис', 'Correct a wrong entry')}</summary>
                <ActionForm action={saveOutcome} hidden={{ ...hidden, correction: '1' }} className="mt-3 flex flex-wrap items-end gap-3">
                  <label className={LABEL}>
                    {t('Вярното състояние', 'The correct state')}
                    <select name="to" required className={INPUT} defaultValue="consultation_attended">
                      {(['consultation_attended', 'treatment_proposed', 'treatment_accepted'] as const).map((stage) => (
                        <option key={stage} value={stage}>{stageLabel(stage, locale)}</option>
                      ))}
                    </select>
                  </label>
                  <label className={`${LABEL} flex-1`}>
                    {t('Какво беше грешно', 'What was wrong')}
                    <input type="text" name="note" required minLength={3} maxLength={300} className={`${INPUT} w-full`} />
                  </label>
                  <button type="submit" className={BUTTON}>{t('Коригирай', 'Correct')}</button>
                </ActionForm>
                <p className="mt-2 text-xs text-[var(--color-muted)]">
                  {t('Корекцията спира всичко, което грешният запис е задействал.', 'A correction stops whatever the wrong entry set in motion.')}
                </p>
              </details>
            </div>
          ) : null}

          {row.stage !== 'closed_not_proceeding' && row.stage !== 'treatment_started' ? (
            <ActionForm action={closeLead} hidden={{ org, lead_id: leadId }} className="mt-4">
              <button type="submit" className={BUTTON}>{t('Не продължава', 'Not proceeding')}</button>
            </ActionForm>
          ) : null}
        </div>
      ) : null}

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Контакт с пациента', 'Contacting the patient')}</h2>
        <ul className="mt-3 flex flex-col gap-1 text-sm">
          {FU_PURPOSES.map((purpose) => (
            <li key={purpose.key} className="flex flex-wrap gap-2">
              <span className={permissions[purpose.key] ? 'text-emerald-800' : 'text-[var(--color-muted)]'}>
                {permissions[purpose.key] ? t('Разрешено', 'Allowed') : t('Не е разрешено', 'Not allowed')}
              </span>
              <span>{purpose.label[locale]}</span>
              <span className="text-xs text-[var(--color-muted)]">{purpose.text[locale]}</span>
            </li>
          ))}
        </ul>
        {!person.email ? <p className={`mt-2 ${MUTED}`}>{t('Няма имейл адрес: не може да се изпрати нищо.', 'There is no e-mail address: nothing can be sent.')}</p> : null}
        {suppressed ? <p className="mt-2 text-sm text-red-800">{t('Адресът е в списъка „не изпращай“ на клиниката.', "The address is on the clinic's do-not-send list.")}</p> : null}
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          {t(
            'Запитването само по себе си позволява съобщения по повод същото запитване и поискан час. За проследяване след консултация и за маркетинг е нужно отделно записано съгласие.',
            'An enquiry by itself allows messages about that enquiry and a requested appointment. Following up a consultation, and marketing, each need their own recorded permission.',
          )}
        </p>

        {canManage ? (
          <div className="mt-4 flex flex-col gap-4">
            <ActionForm action={saveConsent} hidden={{ org, lead_id: leadId }} className="flex flex-wrap items-end gap-3">
              <label className={LABEL}>
                {t('Вид съобщения', 'Kind of message')}
                <select name="purpose" className={INPUT} defaultValue="follow_up">
                  {FU_PURPOSES.map((purpose) => (
                    <option key={purpose.key} value={purpose.key}>{purpose.label[locale]}</option>
                  ))}
                </select>
              </label>
              <label className={LABEL}>
                {t('Решение', 'Decision')}
                <select name="granted" className={INPUT} defaultValue="1">
                  <option value="1">{t('Съгласи се', 'Agreed')}</option>
                  <option value="0">{t('Оттегли съгласието', 'Withdrew')}</option>
                </select>
              </label>
              <label className={`${LABEL} flex-1`}>
                {t('Как и кога (основание)', 'How and when (basis)')}
                <input type="text" name="basis" required minLength={3} maxLength={120} placeholder={t('напр. устно, на консултацията', 'e.g. verbally, at the consultation')} className={`${INPUT} w-full`} />
              </label>
              <button type="submit" className={BUTTON}>{t('Запиши съгласие', 'Record')}</button>
            </ActionForm>

            <div className="flex flex-wrap gap-2">
              {row.awaiting_staff || (replies ?? []).length ? (
                <ActionForm action={saveReply} hidden={{ org, lead_id: leadId, resolved: '1' }}>
                  <button type="submit" className={BUTTON}>{t('Отговорихме на пациента', 'We answered the patient')}</button>
                </ActionForm>
              ) : (
                <ActionForm action={saveReply} hidden={{ org, lead_id: leadId }}>
                  <button type="submit" className={BUTTON}>{t('Пациентът отговори', 'The patient replied')}</button>
                </ActionForm>
              )}
              <ActionForm action={saveFlag} hidden={{ org, lead_id: leadId, flag: 'paused', value: row.paused ? '0' : '1' }}>
                <button type="submit" className={BUTTON}>{row.paused ? t('Махни паузата', 'Remove the pause') : t('Спри проследяването', 'Pause follow-ups')}</button>
              </ActionForm>
              <ActionForm action={resumeAutomation} hidden={{ org, lead_id: leadId }}>
                <button type="submit" className={BUTTON}>{t('Продължи поредиците', 'Resume sequences')}</button>
              </ActionForm>
              {!row.do_not_contact ? (
                <ActionForm action={saveFlag} hidden={{ org, lead_id: leadId, flag: 'do_not_contact', value: '1' }}>
                  <button type="submit" className={BUTTON}>{t('Не търсете повече', 'Do not contact')}</button>
                </ActionForm>
              ) : null}
              <ActionForm action={saveOptOut} hidden={{ org, lead_id: leadId }}>
                <button type="submit" className={BUTTON}>{t('Пациентът се отписа', 'The patient opted out')}</button>
              </ActionForm>
            </div>
            <p className="text-xs text-[var(--color-muted)]">
              {t(
                'Отговорите на пациентите пристигат в пощата на клиниката, не тук. Отбележете отговор, за да спрат автоматичните съобщения, докато човек поеме разговора.',
                "Patients' replies arrive in the clinic's own mailbox, not here. Record a reply so automatic messages stop while a person takes over.",
              )}
            </p>
          </div>
        ) : null}
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Задачи', 'Tasks')}</h2>
        {openTasks.length === 0 ? <p className={`mt-2 ${MUTED}`}>{t('Няма отворени задачи.', 'No open tasks.')}</p> : null}
        <ul className="mt-3 flex flex-col gap-3">
          {openTasks.map((task) => (
            <li key={task.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-line)] pb-3 last:border-0 last:pb-0">
              <div className="text-sm">
                <p>{taskLabel(task.kind, locale)}</p>
                <p className="text-xs text-[var(--color-muted)]">
                  {task.title} · {task.due_on}
                  {task.detail ? ` · ${task.detail}` : ''}
                </p>
              </div>
              {canManage ? (
                <div className="flex gap-2">
                  <ActionForm action={closeTask} hidden={{ org, lead_id: leadId, task_id: task.id, status: 'done' }}>
                    <button type="submit" className={BUTTON}>{t('Готово', 'Done')}</button>
                  </ActionForm>
                  <ActionForm action={closeTask} hidden={{ org, lead_id: leadId, task_id: task.id, status: 'dismissed' }}>
                    <button type="submit" className={BUTTON}>{t('Отпада', 'Dismiss')}</button>
                  </ActionForm>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {canManage ? (
          <ActionForm action={addTask} hidden={{ org, lead_id: leadId }} className="mt-4 flex flex-wrap items-end gap-3">
            <label className={`${LABEL} flex-1`}>
              {t('Нова задача', 'New task')}
              <input type="text" name="title" required minLength={3} maxLength={200} className={`${INPUT} w-full`} />
            </label>
            <label className={LABEL}>
              {t('Срок', 'Due')}
              <input type="date" name="due_on" required defaultValue={today} className={INPUT} />
            </label>
            <button type="submit" className={BUTTON}>{t('Добави', 'Add')}</button>
          </ActionForm>
        ) : null}
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Автоматични поредици', 'Automatic sequences')}</h2>
        {(enrolments ?? []).length === 0 ? <p className={`mt-2 ${MUTED}`}>{t('Запитването не е в нито една поредица.', 'This lead is not in any sequence.')}</p> : null}
        <ul className="mt-3 flex flex-col gap-4">
          {(enrolments ?? []).map((enrolment) => {
            const steps = (actions ?? []).filter((action) => action.enrolment_id === enrolment.id)
            const status: Record<string, string> = { active: t('върви', 'running'), paused: t('на пауза', 'paused'), stopped: t('спряна', 'stopped'), completed: t('приключила', 'finished') }
            return (
              <li key={enrolment.id} className="text-sm">
                <p>
                  {sequenceName.get(enrolment.sequence_id) ?? '—'} <span className="text-[var(--color-muted)]">· {status[enrolment.status] ?? enrolment.status}</span>
                </p>
                <ul className="mt-1 flex flex-col gap-1 text-xs text-[var(--color-muted)]">
                  {steps.map((step) => (
                    <li key={step.id}>
                      {step.kind === 'send' ? t('Съобщение', 'Message') : t('Задача', 'Task')} ·{' '}
                      {step.status === 'scheduled' || step.status === 'claimed'
                        ? `${t('предстои на', 'due')} ${when(step.due_at)}`
                        : step.status === 'sent'
                          ? t('изпратено', 'sent')
                          : step.status === 'done'
                            ? t('създадена', 'created')
                            : step.status === 'cancelled'
                              ? t('отменено', 'cancelled')
                              : step.status === 'failed'
                                ? t('неуспешно', 'failed')
                                : `${t('не е изпратено', 'not sent')}: ${skip(step.skip_reason)}`}
                    </li>
                  ))}
                </ul>
              </li>
            )
          })}
        </ul>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Изпратени съобщения', 'Messages sent')}</h2>
        {(messages ?? []).length === 0 ? <p className={`mt-2 ${MUTED}`}>{t('Нищо не е изпращано.', 'Nothing has been sent.')}</p> : null}
        <ul className="mt-3 flex flex-col gap-3">
          {(messages ?? []).map((message) => (
            <li key={message.id} className="text-sm">
              <details>
                <summary className="cursor-pointer">
                  {message.subject} <span className="text-xs text-[var(--color-muted)]">· {when(message.created_at)} · {message.state}</span>
                </summary>
                <pre className="mt-2 whitespace-pre-wrap rounded border border-[var(--color-line)] p-3 font-sans text-xs">{message.body_text}</pre>
              </details>
            </li>
          ))}
        </ul>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('История', 'History')}</h2>
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {(events ?? []).map((event) => (
            <li key={event.id} className="flex flex-wrap justify-between gap-2 border-b border-[var(--color-line)] pb-2 last:border-0 last:pb-0">
              <span>
                {eventLabel[event.kind] ?? event.kind}
                {event.to_stage ? ` · ${stageLabel(event.to_stage, locale)}` : ''}
                {event.kind === 'not_sent' ? ` · ${skip((event.detail as { reason?: string } | null)?.reason ?? null)}` : ''}
                {event.kind === 'correction' && (event.detail as { note?: string } | null)?.note ? ` · ${(event.detail as { note: string }).note}` : ''}
              </span>
              <span className="text-xs text-[var(--color-muted)]">{when(event.created_at)}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
