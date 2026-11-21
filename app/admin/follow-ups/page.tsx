import Link from 'next/link'
import { counts } from '@/lib/followups/domain'
import { sendingEnabledInEnv } from '@/lib/followups/provider'
import type { StateRow } from '@/lib/followups/store'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Organization } from '@/lib/types'
import { setClinicModule, setClinicSending, setGlobalSendingPaused } from './actions'

export const dynamic = 'force-dynamic'

const BUTTON = 'rounded border border-[var(--color-line)] px-2 py-1 text-xs'

/**
 * Patient follow-up across clients: the switches, and counts.
 *
 * Counts only. No patient's name, address or message is on this page, and none
 * is queried for it: the columns read below are an organisation id and a
 * status. A table, not a dashboard - charts, filters and exports are still
 * locked in CLAUDE.md.
 */
export default async function AdminFollowupsPage() {
  const supabase = await createSupabaseServerClient()
  const now = new Date().toISOString()
  const today = now.slice(0, 10)

  const { data: organizations } = await supabase.from('organizations').select('*').order('name')
  const { data: settingsRows, error: settingsError } = await supabase.from('followup_settings').select('*')

  if (settingsError) {
    return (
      <section className="flex flex-col gap-3">
        <h1 className="text-lg font-medium tracking-tight">Patient follow-up</h1>
        <p className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          The follow-up tables are not in this database yet. Apply migrations 0034 and 0035 first (see FOLLOWUPS.md).
        </p>
      </section>
    )
  }

  const [{ data: global }, { data: states }, { data: tasks }, { data: sequences }, { data: enrolments }, { data: actions }, { data: messages }, { data: suppressions }, { data: inbound }] =
    await Promise.all([
      supabase.from('followup_global').select('sending_paused').eq('id', true).maybeSingle(),
      supabase.from('followup_lead_state').select('organization_id, stage, appointment_at, appointment_status').not('followup_id', 'is', null),
      supabase.from('followup_tasks').select('organization_id, due_on').eq('status', 'open'),
      supabase.from('followup_sequences').select('organization_id').eq('status', 'live'),
      supabase.from('followup_enrolments').select('organization_id').eq('status', 'active'),
      supabase.from('followup_actions').select('organization_id, status').in('status', ['skipped', 'failed']),
      supabase.from('followup_messages').select('organization_id, state').eq('is_test', false),
      supabase.from('followup_suppressions').select('organization_id'),
      supabase.from('followup_inbound').select('organization_id').eq('status', 'open'),
    ])

  const settings = new Map((settingsRows ?? []).map((row) => [row.organization_id as string, row]))
  const tally = (rows: { organization_id: string }[] | null, org: string, keep: (row: Record<string, unknown>) => boolean = () => true) =>
    (rows ?? []).filter((row) => row.organization_id === org && keep(row as Record<string, unknown>)).length

  const envOn = sendingEnabledInEnv()
  const hasKey = Boolean(process.env.RESEND_API_KEY)
  const globalPaused = global?.sending_paused !== false
  const clients = ((organizations ?? []) as Organization[]).filter((org) => org.client_type !== 'ecommerce')

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href="/admin" className="text-xs text-[var(--color-muted)] underline underline-offset-4">
          Clients
        </Link>
        <h1 className="mt-2 text-lg font-medium tracking-tight">Patient follow-up</h1>
        <p className="text-sm text-[var(--color-muted)]">
          E-mail only. A message leaves only when all four are on: the environment flag, the global switch,
          the clinic&apos;s sending switch, and a sequence the clinic&apos;s owner switched on.
        </p>
      </div>

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
        <h2 className="text-sm font-medium">Global</h2>
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          <li>
            Environment flag <code>FOLLOWUP_SENDING</code>:{' '}
            <span className={envOn ? 'text-emerald-700' : 'text-[var(--color-muted)]'}>{envOn ? 'on' : 'off'}</span>
            <span className="text-[var(--color-muted)]"> · mail provider key {hasKey ? 'present' : 'absent'}</span>
          </li>
          <li>
            Global switch:{' '}
            <span className={globalPaused ? 'text-amber-700' : 'text-emerald-700'}>{globalPaused ? 'paused' : 'sending allowed'}</span>
          </li>
        </ul>
        <form action={setGlobalSendingPaused} className="mt-3">
          <input type="hidden" name="paused" value={globalPaused ? '0' : '1'} />
          <button type="submit" className={BUTTON}>
            {globalPaused ? 'Allow sending (all clients)' : 'Pause all sending now'}
          </button>
        </form>
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          Pausing takes effect on the next step that comes due. A step that comes due while paused is
          skipped with the reason on file; it is not sent when the pause is lifted.
        </p>
      </div>

      <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
        <table className="w-full min-w-[64rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--color-line)] text-left text-xs uppercase tracking-wide text-[var(--color-muted)]">
              <th className="px-4 py-3 font-medium">Client</th>
              <th className="px-4 py-3 font-medium">Module</th>
              <th className="px-4 py-3 font-medium">Sending</th>
              <th className="px-4 py-3 font-medium">Tracked</th>
              <th className="px-4 py-3 font-medium">Outcome not recorded</th>
              <th className="px-4 py-3 font-medium">Tasks open / overdue</th>
              <th className="px-4 py-3 font-medium">Sequences on</th>
              <th className="px-4 py-3 font-medium">Enrolled</th>
              <th className="px-4 py-3 font-medium">Sent</th>
              <th className="px-4 py-3 font-medium">Not sent / failed</th>
              <th className="px-4 py-3 font-medium">Do-not-send</th>
              <th className="px-4 py-3 font-medium">Replies waiting</th>
            </tr>
          </thead>
          <tbody>
            {clients.map((org) => {
              const mine = settings.get(org.id)
              const enabled = mine?.enabled === true
              const tracked = ((states ?? []) as unknown as StateRow[]).filter((row) => row.organization_id === org.id)
              return (
                <tr key={org.id} className="border-b border-[var(--color-line)] last:border-0">
                  <td className="px-4 py-3">
                    <Link href={`/o/${org.slug}/follow-ups`} className="underline underline-offset-4">
                      {org.name}
                    </Link>
                    <p className="text-xs text-[var(--color-muted)]">
                      {org.patient_email_from ? 'sender set' : 'no sender address'}
                      {mine?.paused ? ' · paused by the clinic' : ''}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    <form action={setClinicModule} className="flex items-center gap-2">
                      <input type="hidden" name="organization_id" value={org.id} />
                      <input type="hidden" name="enabled" value={enabled ? '0' : '1'} />
                      <span className={enabled ? 'text-emerald-700' : 'text-[var(--color-muted)]'}>{enabled ? 'On' : 'Off'}</span>
                      <button type="submit" className={BUTTON}>{enabled ? 'Switch off' : 'Switch on'}</button>
                    </form>
                  </td>
                  <td className="px-4 py-3">
                    {enabled ? (
                      <form action={setClinicSending} className="flex items-center gap-2">
                        <input type="hidden" name="organization_id" value={org.id} />
                        <input type="hidden" name="sending_enabled" value={mine?.sending_enabled ? '0' : '1'} />
                        <span className={mine?.sending_enabled ? 'text-emerald-700' : 'text-[var(--color-muted)]'}>{mine?.sending_enabled ? 'Allowed' : 'Off'}</span>
                        <button type="submit" className={BUTTON}>{mine?.sending_enabled ? 'Switch off' : 'Allow'}</button>
                      </form>
                    ) : (
                      <span className="text-[var(--color-muted)]">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 tabular-nums">{tracked.length}</td>
                  <td className="px-4 py-3 tabular-nums">{counts(tracked, now).unconfirmed}</td>
                  <td className="px-4 py-3 tabular-nums">
                    {tally(tasks, org.id)} / {tally(tasks, org.id, (row) => String(row.due_on) < today)}
                  </td>
                  <td className="px-4 py-3 tabular-nums">{tally(sequences, org.id)}</td>
                  <td className="px-4 py-3 tabular-nums">{tally(enrolments, org.id)}</td>
                  <td className="px-4 py-3 tabular-nums">{tally(messages, org.id, (row) => row.state !== 'queued' && row.state !== 'failed')}</td>
                  <td className="px-4 py-3 tabular-nums">
                    {tally(actions, org.id, (row) => row.status === 'skipped')} / {tally(actions, org.id, (row) => row.status === 'failed')}
                  </td>
                  <td className="px-4 py-3 tabular-nums">{tally(suppressions, org.id)}</td>
                  <td className="px-4 py-3 tabular-nums">{tally(inbound, org.id)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[var(--color-muted)]">
        Counts are tallied from up to 1,000 rows per query, which is honest at today&apos;s volume. See FOLLOWUPS.md
        for what each switch does and what still needs a decision before any clinic is switched on.
      </p>
    </section>
  )
}
