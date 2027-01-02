import Link from 'next/link'
import { requirePlatformAdmin } from '@/lib/auth'
import { dateRange, formatWhen, rate, showRate } from '@/lib/newsletter/domain'
import { RESEND_LIMITS, newsletterProvider, newsletterSendingEnabledInEnv, publicBaseUrl } from '@/lib/newsletter/provider'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Organization } from '@/lib/types'
import { setAssignment, setClinicModule, setClinicSending, setGlobalPaused, setSender, setSenderVerified } from './actions'

export const dynamic = 'force-dynamic'

const BUTTON = 'rounded border border-[var(--color-line)] px-2 py-1 text-xs'
const INPUT = 'rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1 text-xs'
const TH = 'px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]'
const TD = 'border-t border-[var(--color-line)] px-3 py-2 align-top'

interface Checks {
  organization_id: string
  unchecked_scheduled: number
  approved_scheduled: number
  unscheduled: number
  disapproved: number
}

interface Disapproval {
  organization_id: string
  issue_number: number
  title: string
  disapproved_at: string
  disapproval_kind: string
  disapproval_reason: string | null
}

interface Summary {
  organization_id: string
  subscribed: number
  review_required: number
  stopped: number
  new_subscribers: number
  unsubscribes: number
  issues_sent: number
  intended: number
  accepted: number
  delivered: number
  bounced: number
  complained: number
  failed: number
  clickers: number
  awaiting_approval: number
  next_send_at: string | null
  new_from_form: number
  new_from_staff: number
}

/**
 * Patient education across clients: the switches, each clinic's readiness, and
 * how the newsletters are doing - in counts.
 *
 * No subscriber's name or address is on this page and none is queried for it.
 * The figures come from one database function that returns numbers per clinic.
 * To see a clinic's people an agency user has to be assigned to that clinic,
 * which is done here and written to that clinic's audit trail.
 */
export default async function AdminEducationPage({ searchParams }: { searchParams: Promise<{ days?: string; from?: string; to?: string; error?: string }> }) {
  const q = await searchParams
  const session = await requirePlatformAdmin()
  const db = await createSupabaseServerClient()
  const now = new Date().toISOString()
  const range = dateRange(now, 'Europe/Sofia', q)

  const { data: organizations } = await db.from('organizations').select('*').order('name')
  const { data: settingsRows, error: settingsError } = await db.from('newsletter_settings').select('*')
  if (settingsError) {
    return (
      <section className="flex flex-col gap-3">
        <h1 className="text-lg font-medium tracking-tight">Patient education</h1>
        <p className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          The newsletter tables are not in this database yet. Migration 0036 has to be applied first (see NEWSLETTER.md). Nothing below can be used until then.
        </p>
      </section>
    )
  }

  const [{ data: global }, { data: summaryRows }, { data: assignments }, { data: admins }, { data: checkRows }, { data: disapprovalRows }] = await Promise.all([
    db.from('newsletter_global').select('sending_paused').eq('id', true).maybeSingle(),
    db.rpc('newsletter_agency_summary', { p_from: range.from, p_to: range.to }),
    db.from('newsletter_agency_assignments').select('organization_id, user_id'),
    db.from('profiles').select('id, email, full_name').eq('is_platform_admin', true),
    db.rpc('newsletter_agency_checks'),
    db.rpc('newsletter_agency_disapprovals'),
  ])
  const checks = new Map(((checkRows ?? []) as Checks[]).map((row) => [row.organization_id, row]))
  const disapprovals = (disapprovalRows ?? []) as Disapproval[]
  const settings = new Map((settingsRows ?? []).map((row) => [row.organization_id as string, row]))
  const summary = new Map(((summaryRows ?? []) as Summary[]).map((row) => [row.organization_id, row]))
  const assigned = (org: string) => ((assignments ?? []) as { organization_id: string; user_id: string }[]).filter((a) => a.organization_id === org).map((a) => a.user_id)
  const nameOf = new Map(((admins ?? []) as { id: string; email: string | null; full_name: string | null }[]).map((a) => [a.id, a.full_name || a.email || a.id.slice(0, 8)]))

  const envOn = newsletterSendingEnabledInEnv()
  const provider = newsletterProvider()
  const paused = global?.sending_paused !== false
  const clients = ((organizations ?? []) as Organization[]).filter((org) => org.client_type !== 'ecommerce')
  const on = clients.filter((org) => settings.get(org.id)?.enabled)
  const n = (value: unknown) => Number(value ?? 0)
  const sum = (key: keyof Summary) => on.reduce((total, org) => total + n(summary.get(org.id)?.[key]), 0)

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href="/admin" className="text-xs text-[var(--color-muted)] underline underline-offset-4">Clients</Link>
        <h1 className="mt-2 text-lg font-medium tracking-tight">Patient education</h1>
        <p className="text-sm text-[var(--color-muted)]">
          Each clinic&apos;s own weekly newsletter. Clear Advance writes the articles; each clinic gets its copy with a send time and can approve or disapprove it, as can its Clear Advance manager. An issue nobody has checked by its time is approved automatically and sent. The clinic owns its list.
        </p>
        <p className="mt-2 text-sm">
          <Link href="/admin/education/library" className="underline underline-offset-4">Content library and editorial calendar</Link>
        </p>
      </div>

      {q.error ? <p role="alert" className="rounded border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">{q.error}</p> : null}

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
        <h2 className="text-sm font-medium">What stands between an approved issue and a patient</h2>
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          <li>
            Mail provider: <span className={provider ? 'text-emerald-700' : 'text-[var(--color-muted)]'}>{provider ? 'Resend, connected' : 'Resend, not connected'}</span>
            <span className="text-[var(--color-muted)]"> — one shared account; each message is sent on its own and every list is kept here, per clinic</span>
          </li>
          <li>Environment flag <code>NEWSLETTER_SENDING</code>: <span className={envOn ? 'text-emerald-700' : 'text-[var(--color-muted)]'}>{envOn ? 'on' : 'off'}</span></li>
          <li>Public address for unsubscribe links (<code>APP_BASE_URL</code>): <span className={publicBaseUrl() ? 'text-emerald-700' : 'text-amber-700'}>{publicBaseUrl() ? 'set' : 'not an https address'}</span></li>
          <li>Global switch: <span className={paused ? 'text-amber-700' : 'text-emerald-700'}>{paused ? 'paused' : 'sending allowed'}</span></li>
        </ul>
        <form action={setGlobalPaused} className="mt-3">
          <input type="hidden" name="paused" value={paused ? '0' : '1'} />
          <button type="submit" className={BUTTON}>{paused ? 'Allow sending (all clinics)' : 'Stop all newsletter sending now'}</button>
        </form>
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          The stop is read again every twenty messages while an issue is going out, so it takes effect within a run. An issue whose time passes while stopped is not sent late; the clinic schedules it again.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Clinics</h2>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className="w-full min-w-[70rem] border-collapse text-sm">
            <thead>
              <tr>
                <th className={TH}>Clinic</th>
                <th className={TH}>Module</th>
                <th className={TH}>Sender and domain</th>
                <th className={TH}>Sending</th>
                <th className={TH}>List</th>
                <th className={TH}>Issues</th>
                <th className={TH}>Assigned managers</th>
              </tr>
            </thead>
            <tbody>
              {clients.map((org) => {
                const mine = settings.get(org.id)
                const enabled = mine?.enabled === true
                const s = summary.get(org.id)
                const people = assigned(org.id)
                const me = people.includes(session.id)
                return (
                  <tr key={org.id}>
                    <td className={TD}>
                      <Link href={`/o/${org.slug}/education`} className="underline underline-offset-4">{org.name}</Link>
                      <p className="text-xs text-[var(--color-muted)]">{mine?.paused ? 'paused by the clinic' : ''}</p>
                    </td>
                    <td className={TD}>
                      <form action={setClinicModule} className="flex items-center gap-2">
                        <input type="hidden" name="organization_id" value={org.id} />
                        <input type="hidden" name="enabled" value={enabled ? '0' : '1'} />
                        <span className={enabled ? 'text-emerald-700' : 'text-[var(--color-muted)]'}>{enabled ? 'On' : 'Off'}</span>
                        <button type="submit" className={BUTTON}>{enabled ? 'Switch off' : 'Switch on'}</button>
                      </form>
                    </td>
                    <td className={TD}>
                      {enabled ? (
                        <div className="flex flex-col gap-2">
                          <form action={setSender} className="flex flex-wrap items-center gap-2">
                            <input type="hidden" name="organization_id" value={org.id} />
                            <input type="text" name="sender_from" defaultValue={mine?.sender_from ?? ''} placeholder="Clinic <news@clinic.example>" aria-label={`Sender for ${org.name}`} className={`${INPUT} w-56`} />
                            <button type="submit" className={BUTTON}>Save</button>
                          </form>
                          {mine?.sender_from ? (
                            <form action={setSenderVerified} className="flex flex-wrap items-center gap-2 text-xs">
                              <input type="hidden" name="organization_id" value={org.id} />
                              <input type="hidden" name="verified" value={mine.sender_verified ? '0' : '1'} />
                              <span className={mine.sender_verified ? 'text-emerald-700' : 'text-amber-700'}>{mine.sender_verified ? 'Domain verified' : 'Domain not verified'}</span>
                              {mine.sender_verified ? null : (
                                <label className="flex items-center gap-1"><input type="checkbox" name="checked" value="yes" required /> SPF, DKIM, DMARC checked</label>
                              )}
                              <button type="submit" className={BUTTON}>{mine.sender_verified ? 'Mark unverified' : 'Mark verified'}</button>
                            </form>
                          ) : null}
                        </div>
                      ) : <span className="text-[var(--color-muted)]">—</span>}
                    </td>
                    <td className={TD}>
                      {enabled ? (
                        <form action={setClinicSending} className="flex items-center gap-2">
                          <input type="hidden" name="organization_id" value={org.id} />
                          <input type="hidden" name="sending_enabled" value={mine?.sending_enabled ? '0' : '1'} />
                          <span className={mine?.sending_enabled ? 'text-emerald-700' : 'text-[var(--color-muted)]'}>{mine?.sending_enabled ? 'Allowed' : 'Off'}</span>
                          <button type="submit" className={BUTTON}>{mine?.sending_enabled ? 'Switch off' : 'Allow'}</button>
                        </form>
                      ) : <span className="text-[var(--color-muted)]">—</span>}
                    </td>
                    <td className={`${TD} tabular-nums`}>
                      {enabled ? (
                        <>
                          {n(s?.subscribed)} with a permission
                          <p className="text-xs text-[var(--color-muted)]">{n(s?.review_required)} to review · {n(s?.stopped)} stopped</p>
                        </>
                      ) : '—'}
                    </td>
                    <td className={TD}>
                      {enabled ? (
                        <>
                          {s?.next_send_at ? `Next: ${formatWhen(s.next_send_at, org.timezone, 'en')}` : 'Nothing scheduled'}
                          <p className="text-xs text-[var(--color-muted)]">
                            {n(checks.get(org.id)?.unchecked_scheduled)} scheduled unchecked (will auto-approve) · {n(checks.get(org.id)?.approved_scheduled)} scheduled approved
                          </p>
                          <p className="text-xs text-[var(--color-muted)]">
                            {n(checks.get(org.id)?.unscheduled)} without a time ·{' '}
                            <span className={n(checks.get(org.id)?.disapproved) ? 'text-red-700' : ''}>{n(checks.get(org.id)?.disapproved)} disapproved</span>
                          </p>
                        </>
                      ) : '—'}
                    </td>
                    <td className={TD}>
                      {enabled ? (
                        <div className="flex flex-col gap-1">
                          <span className="text-xs">{people.length ? people.map((id) => nameOf.get(id) ?? id.slice(0, 8)).join(', ') : 'Nobody'}</span>
                          <form action={setAssignment}>
                            <input type="hidden" name="organization_id" value={org.id} />
                            <input type="hidden" name="assigned" value={me ? '0' : '1'} />
                            <button type="submit" className={BUTTON}>{me ? 'Remove me' : 'Assign me'}</button>
                          </form>
                        </div>
                      ) : <span className="text-[var(--color-muted)]">—</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[var(--color-muted)]">
          Being assigned is what lets an agency user open a clinic&apos;s subscribers, issues and delivery record, and approve or disapprove its issues as Clear Advance.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Disapproved issues</h2>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                <th className={TH}>Clinic</th>
                <th className={TH}>Issue</th>
                <th className={TH}>Disapproved</th>
                <th className={TH}>By</th>
                <th className={TH}>Reason given</th>
              </tr>
            </thead>
            <tbody>
              {disapprovals.map((d) => {
                const org = clients.find((o) => o.id === d.organization_id)
                return (
                  <tr key={`${d.organization_id}-${d.issue_number}`}>
                    <td className={TD}>{org ? <Link href={`/o/${org.slug}/education/newsletters`} className="underline underline-offset-4">{org.name}</Link> : '—'}</td>
                    <td className={TD}>№{d.issue_number} · {d.title}</td>
                    <td className={TD}>{d.disapproved_at ? formatWhen(d.disapproved_at, org?.timezone ?? 'Europe/Sofia', 'en') : '—'}</td>
                    <td className={TD}>{d.disapproval_kind === 'martin' ? 'Clear Advance' : 'the clinic'}</td>
                    <td className={TD}>{d.disapproval_reason ?? '—'}</td>
                  </tr>
                )
              })}
              {disapprovals.length === 0 ? <tr><td className={TD} colSpan={5}>No clinic has disapproved an issue.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[var(--color-muted)]">
          A disapproved issue is not sent and is not approved automatically later. It affects that clinic&apos;s copy only. It comes back only when a person at the clinic, or its assigned manager, takes it up again.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Analytics across clinics · {range.label.en}</h2>
        <form method="get" className="flex flex-wrap items-end gap-2 text-xs">
          <label className="flex flex-col gap-1 text-[var(--color-muted)]">
            Period
            <select name="days" defaultValue={q.days ?? '30'} className={INPUT}>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--color-muted)]">From<input type="date" name="from" defaultValue={q.from ?? ''} className={INPUT} /></label>
          <label className="flex flex-col gap-1 text-[var(--color-muted)]">To<input type="date" name="to" defaultValue={q.to ?? ''} className={INPUT} /></label>
          <button type="submit" className={BUTTON}>Show</button>
        </form>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className="w-full min-w-[64rem] border-collapse text-sm">
            <thead>
              <tr>
                <th className={TH}>Clinic</th>
                <th className={TH}>Issues sent</th>
                <th className={TH}>Intended</th>
                <th className={TH}>Accepted</th>
                <th className={TH}>Delivered</th>
                <th className={TH}>Unique clickers</th>
                <th className={TH}>New subscribers (form / staff)</th>
                <th className={TH}>Unsubscribes</th>
                <th className={TH}>Bounced / complaints / failed</th>
              </tr>
            </thead>
            <tbody>
              {on.map((org) => {
                const s = summary.get(org.id)
                const tracking = settings.get(org.id)?.click_tracking === true
                return (
                  <tr key={org.id}>
                    <td className={TD}><Link href={`/o/${org.slug}/education/analytics`} className="underline underline-offset-4">{org.name}</Link></td>
                    <td className={`${TD} tabular-nums`}>{n(s?.issues_sent)}</td>
                    <td className={`${TD} tabular-nums`}>{n(s?.intended)}</td>
                    <td className={`${TD} tabular-nums`}>{n(s?.accepted)}</td>
                    <td className={`${TD} tabular-nums`}>{showRate(rate(n(s?.delivered), n(s?.accepted)))}</td>
                    <td className={`${TD} tabular-nums`}>{tracking ? showRate(rate(n(s?.clickers), n(s?.delivered))) : 'tracking off'}</td>
                    <td className={`${TD} tabular-nums`}>{n(s?.new_subscribers)} ({n(s?.new_from_form)} / {n(s?.new_from_staff)})</td>
                    <td className={`${TD} tabular-nums`}>{n(s?.unsubscribes)}</td>
                    <td className={`${TD} tabular-nums`}>{n(s?.bounced)} / {n(s?.complained)} / {n(s?.failed)}</td>
                  </tr>
                )
              })}
              {on.length === 0 ? (
                <tr><td className={TD} colSpan={9}>No clinic has the module switched on yet.</td></tr>
              ) : (
                <tr className="font-medium">
                  <td className={TD}>All clinics</td>
                  <td className={`${TD} tabular-nums`}>{sum('issues_sent')}</td>
                  <td className={`${TD} tabular-nums`}>{sum('intended')}</td>
                  <td className={`${TD} tabular-nums`}>{sum('accepted')}</td>
                  <td className={`${TD} tabular-nums`}>{showRate(rate(sum('delivered'), sum('accepted')))}</td>
                  <td className={`${TD} tabular-nums`}>—</td>
                  <td className={`${TD} tabular-nums`}>{sum('new_subscribers')} ({sum('new_from_form')} / {sum('new_from_staff')})</td>
                  <td className={`${TD} tabular-nums`}>{sum('unsubscribes')}</td>
                  <td className={`${TD} tabular-nums`}>{sum('bounced')} / {sum('complained')} / {sum('failed')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="text-sm">
          Account-wide, which is how the provider counts: bounced {showRate(rate(sum('bounced'), sum('accepted')))} (allowed: under {RESEND_LIMITS.bouncePct}%) · complaints{' '}
          {showRate(rate(sum('complained'), sum('delivered')))} (allowed: under {RESEND_LIMITS.complaintPct}%).
        </p>
        <p className="text-xs text-[var(--color-muted)]">
          Delivered is a share of what the provider accepted; accepted is not delivered. Clickers are people, counted only for clinics that switched click tracking on, and are a share of delivered. Days are whole days in Europe/Sofia. The clinic name opens that clinic&apos;s own analytics, which needs an assignment.
        </p>
      </div>
    </section>
  )
}
