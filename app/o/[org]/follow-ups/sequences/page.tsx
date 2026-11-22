import { ActionForm } from '@/components/followups/ActionForm'
import { BUTTON, MUTED, PANEL, PRIMARY } from '@/components/followups/styles'
import { canManageOrg, requireOrgMember } from '@/lib/auth'
import { FU_PURPOSES, reasonLabel, stageLabel, taskLabel } from '@/lib/followups/domain'
import { listSequences, provisionClinic } from '@/lib/followups/library'
import { triggerLabel } from '@/lib/followups/sequences'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { saveSequenceStatus } from '../actions'

export const dynamic = 'force-dynamic'

/**
 * The clinic's sequences: what starts each one, what it does on which day, and
 * what ends it. All arrive switched off. Switching one on is an owner's act and
 * is refused while anything it needs is missing; the page says what.
 *
 * Steps are shown, not edited here: a step editor is deferred (FOLLOWUPS.md).
 */
export default async function FollowupSequencesPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const context = await requireOrgMember(org)
  const { organization } = context
  const locale = organization.locale
  const t = (bg: string, english: string) => (locale === 'en' ? english : bg)
  const supabase = await createSupabaseServerClient()
  if (canManageOrg(context)) await provisionClinic(supabase, organization.id)
  const sequences = await listSequences(supabase, organization.id)
  const canSwitch = Boolean(context.session.profile?.is_platform_admin || context.role === 'owner' || context.role === 'admin')
  const status: Record<string, string> = { draft: t('Изключена', 'Off'), live: t('Включена', 'On'), paused: t('На пауза', 'Paused') }

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Поредици', 'Sequences')}</h1>
        <p className={MUTED}>
          {t(
            'Всяка поредица започва изключена. Преди да включите някоя, прегледайте текстовете ѝ и потвърдете, че клиниката има основание за този вид съобщения.',
            'Every sequence starts switched off. Before switching one on, review its wording and confirm the clinic has a basis for that kind of message.',
          )}
        </p>
      </div>

      {sequences.map((sequence) => {
        const purpose = FU_PURPOSES.find((p) => p.key === sequence.purpose)
        return (
          <div key={sequence.id} className={PANEL}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium">
                  {sequence.name}{' '}
                  <span className={sequence.status === 'live' ? 'text-xs text-emerald-800' : 'text-xs text-[var(--color-muted)]'}>· {status[sequence.status] ?? sequence.status}</span>
                </h2>
                <p className="mt-1 text-xs text-[var(--color-muted)]">
                  {purpose?.label[locale]} · {t('Започва, когато', 'Starts when')}: {triggerLabel(sequence.trigger, locale)}
                  {sequence.reasons.length ? ` · ${t('само при', 'only for')}: ${sequence.reasons.map((r) => reasonLabel(r, locale)).join(', ')}` : ''}
                </p>
                {sequence.text ? <p className="mt-1 text-sm">{sequence.text[locale]}</p> : null}
              </div>
              {canSwitch ? (
                <div className="flex gap-2">
                  {sequence.status === 'live' ? (
                    <ActionForm action={saveSequenceStatus} hidden={{ org, sequence_id: sequence.id, to: 'paused' }}>
                      <button type="submit" className={BUTTON}>{t('Спри', 'Pause')}</button>
                    </ActionForm>
                  ) : (
                    <ActionForm action={saveSequenceStatus} hidden={{ org, sequence_id: sequence.id, to: 'live' }}>
                      <button type="submit" disabled={sequence.blockers.length > 0} className={PRIMARY}>{t('Включи', 'Switch on')}</button>
                    </ActionForm>
                  )}
                </div>
              ) : null}
            </div>

            <ol className="mt-3 flex flex-col gap-1 text-sm">
              {sequence.steps.map((step, index) => (
                <li key={index} className="flex flex-wrap gap-2">
                  <span className="w-28 text-xs text-[var(--color-muted)]">
                    {step.before_appointment
                      ? t(`${step.delay_days} дни преди часа`, `${step.delay_days} day(s) before`)
                      : step.delay_days === 0
                        ? t('Веднага', 'At once')
                        : t(`Ден ${step.delay_days}`, `Day ${step.delay_days}`)}
                  </span>
                  <span>
                    {step.kind === 'send'
                      ? `${t('Имейл', 'E-mail')}: ${step.template?.name ?? step.template_key}`
                      : `${t('Задача за екипа', 'Task for the team')}: ${step.title ?? taskLabel(step.task_kind ?? '', locale)}`}
                    {step.kind === 'send' && !step.template?.published_version_id ? <span className="text-xs text-amber-800"> · {t('текстът не е публикуван', 'wording not published')}</span> : null}
                    {step.reasons?.length ? <span className="text-xs text-[var(--color-muted)]"> · {step.reasons.map((r) => reasonLabel(r, locale)).join(', ')}</span> : null}
                  </span>
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs text-[var(--color-muted)]">
              {t('Спира, когато запитването стане', 'Ends when the lead becomes')}: {sequence.exits.map((exit) => stageLabel(exit, locale)).join(', ')}.{' '}
              {t('Също при отговор на пациента, отписване или „не търсете“.', 'Also on a reply, an opt-out or “do not contact”.')}
            </p>

            {sequence.status !== 'live' && sequence.blockers.length ? (
              <ul className="mt-3 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                {sequence.blockers.map((blocker) => (
                  <li key={blocker.en}>{blocker[locale]}</li>
                ))}
              </ul>
            ) : null}
          </div>
        )
      })}
    </section>
  )
}
