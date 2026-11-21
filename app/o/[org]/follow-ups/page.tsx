import Link from 'next/link'
import { ActionForm } from '@/components/followups/ActionForm'
import { BUTTON, MUTED, PANEL } from '@/components/followups/styles'
import { canManageOrg, requireOrgMember } from '@/lib/auth'
import { formatBg } from '@/lib/datetime'
import {
  TODAY_SECTIONS,
  addDays,
  counts,
  localDate,
  reasonLabel,
  stageLabel,
  taskLabel,
  todaySection,
  type TodaySection,
} from '@/lib/followups/domain'
import { reconcile } from '@/lib/followups/engine'
import type { StateRow } from '@/lib/followups/store'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { closeTask, saveAttendance } from './actions'

export const dynamic = 'force-dynamic'

interface TaskRow {
  id: string
  lead_id: string
  kind: string
  title: string
  due_on: string
}

/**
 * What needs doing today, in the order a receptionist works through it.
 *
 * Opening this page is also what makes the follow-up side catch up with the
 * pipeline (`reconcile`): a clinic that never had a scheduler pointed at the
 * worker still gets its tasks and its "needs an outcome" list, because looking
 * is enough. Nothing is sent from here.
 *
 * Counts, not charts, and no filters: reporting is still locked in CLAUDE.md.
 */
export default async function FollowupTodayPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const context = await requireOrgMember(org)
  const { organization } = context
  const locale = organization.locale
  const en = locale === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)
  const canManage = canManageOrg(context)
  const supabase = await createSupabaseServerClient()
  const now = new Date().toISOString()

  if (canManage) {
    try {
      await reconcile(supabase, organization.id, { userId: context.session.id, source: 'staff' }, now)
    } catch (err) {
      // The list below is still worth showing; it is just a little behind.
      console.error('[followups] reconcile failed', { organization: organization.slug }, err instanceof Error ? err.message : err)
    }
  }

  const [{ data: stateRows }, { data: taskRows }] = await Promise.all([
    supabase.from('followup_lead_state').select('*').eq('organization_id', organization.id).order('lead_created_at', { ascending: false }).limit(1000),
    supabase.from('followup_tasks').select('*').eq('organization_id', organization.id).eq('status', 'open').order('due_on', { ascending: true }).limit(500),
  ])
  const states = (stateRows ?? []) as StateRow[]
  const tasks = (taskRows ?? []) as TaskRow[]
  const today = localDate(now, organization.timezone)
  const since = addDays(today, -30)

  const tasksByLead = new Map<string, TaskRow[]>()
  for (const task of tasks) tasksByLead.set(task.lead_id, [...(tasksByLead.get(task.lead_id) ?? []), task])

  const sections = new Map<TodaySection, StateRow[]>()
  for (const row of states) {
    const due = (tasksByLead.get(row.lead_id) ?? []).some((task) => task.due_on <= today)
    const section = todaySection(row, { openTasksDue: due, nowIso: now, sinceDate: since })
    if (section) sections.set(section, [...(sections.get(section) ?? []), row])
  }

  // Names only for the people actually listed, and only here on the page.
  const listed = [...new Set([...sections.values()].flat().map((row) => row.lead_id))].slice(0, 300)
  const names = new Map<string, string>()
  if (listed.length) {
    const { data: people } = await supabase.from('leads').select('id, name').eq('organization_id', organization.id).in('id', listed)
    for (const person of people ?? []) names.set(person.id, person.name)
  }

  const tally = counts(states, now)
  const figures: [string, number][] = [
    [t('Запитвания', 'Enquiries'), tally.enquiries],
    [t('Записани', 'Booked'), tally.booked],
    [t('Без отбелязан резултат', 'Outcome not recorded'), tally.unconfirmed],
    [t('Обмислят', 'Deciding'), tally.pending],
    [t('Приели', 'Accepted'), tally.accepted],
    [t('Започнали', 'Started'), tally.started],
  ]
  const hidden = { org }
  const empty = [...sections.values()].every((rows) => rows.length === 0)

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Днес', 'Today')}</h1>
        <p className={MUTED}>
          {t(
            'Какво чака човек от екипа. Оттук не се изпраща нищо на пациенти.',
            'What is waiting for someone on the team. Nothing is sent to patients from here.',
          )}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {figures.map(([label, value]) => (
          <div key={label} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3">
            <dt className="text-xs text-[var(--color-muted)]">{label}</dt>
            <dd className="mt-1 text-xl font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      {empty ? <p className={MUTED}>{t('Няма нищо за днес.', 'Nothing is waiting today.')}</p> : null}

      {TODAY_SECTIONS.map((section) => {
        const rows = sections.get(section.key) ?? []
        if (!rows.length) return null
        return (
          <div key={section.key} className={PANEL}>
            <h2 className="text-sm font-medium">
              {section.label[locale]} <span className="text-[var(--color-muted)] tabular-nums">· {rows.length}</span>
            </h2>
            <p className="mt-1 text-xs text-[var(--color-muted)]">{section.text[locale]}</p>
            <ul className="mt-3 flex flex-col gap-3">
              {rows.slice(0, 50).map((row) => {
                const mine = tasksByLead.get(row.lead_id) ?? []
                return (
                  <li key={row.lead_id} className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--color-line)] pb-3 last:border-0 last:pb-0">
                    <div className="text-sm">
                      <Link href={`/o/${org}/follow-ups/${row.lead_id}`} className="underline underline-offset-4">
                        {names.get(row.lead_id) ?? t('Запитване', 'Lead')}
                      </Link>
                      <p className="text-xs text-[var(--color-muted)]">
                        {stageLabel(row.stage, locale)}
                        {row.reason ? ` · ${reasonLabel(row.reason, locale)}` : ''}
                        {row.callback_on ? ` · ${t('контакт на', 'contact on')} ${row.callback_on}` : ''}
                        {section.key === 'outcome' && row.appointment_at ? ` · ${en ? new Date(row.appointment_at).toLocaleString('en-GB', { timeZone: organization.timezone, dateStyle: 'medium', timeStyle: 'short' }) : formatBg(row.appointment_at, organization.timezone)}` : ''}
                        {section.key === 'started' && row.started_on ? ` · ${row.started_on}` : ''}
                      </p>
                      {mine.slice(0, 3).map((task) => (
                        <p key={task.id} className="mt-1 text-xs">
                          {taskLabel(task.kind, locale)}
                          <span className="text-[var(--color-muted)]"> · {task.title} · {task.due_on}</span>
                        </p>
                      ))}
                    </div>
                    {canManage && section.key === 'outcome' && row.appointment_id ? (
                      <div className="flex flex-wrap gap-2">
                        {([['attended', t('Яви се', 'Attended')], ['no_show', t('Не се яви', 'No show')], ['cancelled', t('Отказан', 'Cancelled')]] as const).map(([status, label]) => (
                          <ActionForm key={status} action={saveAttendance} hidden={{ ...hidden, lead_id: row.lead_id, appointment_id: row.appointment_id!, status }}>
                            <button type="submit" className={BUTTON}>{label}</button>
                          </ActionForm>
                        ))}
                      </div>
                    ) : null}
                    {canManage && section.key === 'tasks' ? (
                      <div className="flex flex-wrap gap-2">
                        {mine.filter((task) => task.due_on <= today).slice(0, 3).map((task) => (
                          <ActionForm key={task.id} action={closeTask} hidden={{ ...hidden, lead_id: row.lead_id, task_id: task.id, status: 'done' }}>
                            <button type="submit" className={BUTTON}>{t('Готово', 'Done')}</button>
                          </ActionForm>
                        ))}
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {rows.length > 50 ? <p className="mt-3 text-xs text-[var(--color-muted)]">{t(`Показани са първите 50 от ${rows.length}.`, `Showing the first 50 of ${rows.length}.`)}</p> : null}
          </div>
        )
      })}
    </section>
  )
}
