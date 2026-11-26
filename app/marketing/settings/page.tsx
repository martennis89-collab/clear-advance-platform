import Link from 'next/link'
import { removeView } from '@/app/marketing/shell-actions'
import { humanise } from '@/components/marketing/strategy-tags'
import {
  BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Empty, Fact, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH,
  Tabs, Tag, fmtDate, fmtWhen,
} from '@/components/marketing/ui'
import { requireMarketing, roleCan } from '@/lib/marketing/access'
import { PRODUCTION_STANDARD } from '@/lib/marketing/brief'
import { peopleNames } from '@/lib/marketing/people'
import { getSettings, list } from '@/lib/marketing/service'
import { ROLE_LABELS, type MktPermission, type MktRole, type Prompt, type Settings, type Staff } from '@/lib/marketing/types'
import { staffNames } from '../intelligence/people'
import {
  addStaff, approvePrompt, changeStaff, restorePrompt, saveAllowlist, saveGeneral, saveHeuristics, savePrompt, saveRhythm, saveThresholds, setAutomation, withdrawPrompt,
} from './actions'

export const dynamic = 'force-dynamic'

const TABS: [string, string][] = [['general', 'General'], ['team', 'Team'], ['prompts', 'Prompts'], ['automations', 'Automations'], ['privacy', 'Privacy'], ['views', 'Saved views']]
const BASE = '/marketing/settings'
const MUTED = 'text-[var(--color-muted)]'
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

// What each threshold does, in the words of the code that reads it (lib/marketing/evidence.ts, metrics.ts, matrix.ts).
const THRESHOLDS: Record<string, [string, string]> = {
  min_impressions_for_delivery: ['Impressions before delivery counts', 'Below this many impressions an ad or variant is treated as not having delivered enough to say anything about: its evidence reads "insufficient data".'],
  min_spend_for_judgement: ['Spend before any judgement', 'Below this spend (in the client\'s currency) nothing is judged. At five times this spend with no enquiries at all, the result is flagged as a likely failure rather than as too early.'],
  min_leads_for_promising: ['Enquiries before "promising"', 'Fewer enquiries than this and a result cannot be suggested as promising, however good the rates look.'],
  min_leads_for_quality: ['Enquiries before judging quality', 'Fewer enquiries than this and the qualification and booking rates are not judged, and no funnel bottleneck is named.'],
  min_attended_for_validated: ['Attended consultations before "validated"', 'A result is only suggested as validated with at least this many attended consultations, at least one accepted treatment, and 30 days since the test ended.'],
  stale_days: ['Days until evidence is stale', 'Evidence older than this many days is shown as "needs retesting" in the coverage matrix.'],
  low_qualification_rate: ['Low qualification rate', 'Qualified enquiries as a share of all enquiries. Below this, qualification is named as the bottleneck.'],
  low_booking_rate: ['Low booking rate', 'Booked consultations as a share of all enquiries. Below this, booking is named as the bottleneck.'],
  low_attendance_rate: ['Low attendance rate', 'Attended consultations as a share of booked ones. Below this, attendance is named as the bottleneck.'],
  low_acceptance_rate: ['Low acceptance rate', 'Accepted treatments as a share of attended consultations. Below this, acceptance is named as the bottleneck.'],
}
const PERMISSIONS: [MktPermission, string, string][] = [
  ['write', 'Create and edit', 'Working records: clients, briefs, assets, campaigns, experiments, tasks, library drafts.'],
  ['approve', 'Approve work', 'Offers, briefs, assets, campaign plans and reports; marking library content as reviewed.'],
  ['publish_master', 'Publish master', 'Approve knowledge items and prompts, publish playbook versions, promote learnings.'],
  ['admin', 'Administer', 'These settings, prompts and automations.'],
]

type Query = { tab?: string; error?: string; ok?: string }
type Context = Awaited<ReturnType<typeof requireMarketing>>

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Query> }) {
  const [context, q] = await Promise.all([requireMarketing(), searchParams])
  const tab = TABS.some(([key]) => key === q.tab) ? q.tab! : 'general'
  return (
    <>
      <PageHeader title="Settings" lead="How the Marketing OS is set up: the planning figures it uses, who works in it, the prompts and the fixed automations. Reading is open to all marketing staff; changing needs the administer permission." />
      <Notice error={q.error} ok={q.ok} />
      <Tabs tabs={TABS} active={tab} base={BASE} />
      {tab === 'general' ? <General context={context} /> : null}
      {tab === 'team' ? <Team context={context} /> : null}
      {tab === 'prompts' ? <Prompts context={context} /> : null}
      {tab === 'automations' ? <Automations context={context} /> : null}
      {tab === 'privacy' ? <Privacy context={context} /> : null}
      {tab === 'views' ? <Views context={context} /> : null}
    </>
  )
}

function ReadOnly() {
  return <p className={`text-xs ${MUTED}`}>Your role can read these settings but not change them.</p>
}

// ----------------------------------------------------------------- general
async function General({ context: { db, can } }: { context: Context }) {
  const settings = await getSettings(db)
  const admin = can('admin')
  const thresholdKeys = [...Object.keys(THRESHOLDS).filter((k) => k in (settings.thresholds ?? {})), ...Object.keys(settings.thresholds ?? {}).filter((k) => !(k in THRESHOLDS))]
  const rhythm = [...(settings.weekly_rhythm ?? []), ...(admin ? [{ day: '', title: '', body: '' }, { day: '', title: '', body: '' }] : [])]
  const heuristics = [...(settings.budget_heuristics ?? []), ...(admin ? [null] : [])]

  return (
    <>
      <Panel title="Methodology and naming">
        <form action={saveGeneral} className="flex flex-col gap-4">
          <fieldset disabled={!admin} className={GRID2}>
            <Field label="Methodology name" hint="How the agency's method is named in reports and briefs."><input name="methodology_name" required defaultValue={settings.methodology_name} className={INPUT} /></Field>
            <Field label="Agency code" hint="2-6 capital letters or digits. The first part of every creative name. Changing it does not rename existing creatives.">
              <input name="agency_code" required pattern="[A-Za-z0-9]{2,6}" maxLength={6} defaultValue={settings.agency_code} className={`${INPUT} max-w-32 font-mono uppercase`} />
            </Field>
          </fieldset>
          {admin ? <div><button type="submit" className={BUTTON_PRIMARY}>Save</button></div> : <ReadOnly />}
        </form>
      </Panel>

      <Panel id="heuristics" title="Budget heuristics" note="Internal planning heuristics, not Meta requirements.">
        <form action={saveHeuristics} className="flex flex-col gap-3">
          <p className={`max-w-3xl text-sm ${MUTED}`}>
            How many concepts the agency plans to run at once for a monthly budget. These are our own rules of thumb for spreading a budget thinly enough to learn and not so thinly that nothing delivers.
            Meta publishes no such table, and nothing here is enforced by any platform. They feed planning suggestions only.
          </p>
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Monthly budget from</th><th className={TH}>Fewest concepts</th><th className={TH}>Most concepts</th></tr></thead>
              <tbody>
                {heuristics.map((row, i) => (
                  <tr key={row ? row.monthly : `new-${i}`}>
                    <td className={TD}><input name="monthly" type="number" min={0} step="any" aria-label={row ? 'Monthly budget' : 'New row: monthly budget'} defaultValue={row?.monthly ?? ''} disabled={!admin} placeholder={row ? undefined : 'Add a row'} className={`${INPUT} max-w-36`} /></td>
                    <td className={TD}><input name="min" type="number" min={1} step={1} aria-label={row ? 'Fewest concepts' : 'New row: fewest concepts'} defaultValue={row?.min ?? ''} disabled={!admin} className={`${INPUT} max-w-24`} /></td>
                    <td className={TD}><input name="max" type="number" min={1} step={1} aria-label={row ? 'Most concepts' : 'New row: most concepts'} defaultValue={row?.max ?? ''} disabled={!admin} className={`${INPUT} max-w-24`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {admin ? (
            <div className="flex flex-wrap items-center gap-3"><button type="submit" className={BUTTON_PRIMARY}>Save heuristics</button><span className={`text-xs ${MUTED}`}>Clear all three cells of a row to remove it. Budgets are in each client&apos;s own currency.</span></div>
          ) : <ReadOnly />}
        </form>
      </Panel>

      <Panel id="thresholds" title="Decision thresholds" note="Every one is a judgement call of ours, so every one is a setting. None is a universal rule.">
        <form action={saveThresholds} className="flex flex-col gap-4">
          <p className={`max-w-3xl text-sm ${MUTED}`}>
            These decide what the decision support suggests: when there is too little data to say anything, and when a rate is low enough to point at. They only shape suggestions. A person records every evaluation, and may disagree.
          </p>
          <div className={GRID2}>
            {thresholdKeys.map((key) => {
              const [label, description] = THRESHOLDS[key] ?? [humanise(key), 'A threshold stored in the settings that this screen has no description for.']
              const rate = key.endsWith('_rate')
              return (
                <div key={key}>
                  <input type="hidden" name="key" value={key} />
                  <Field label={label} hint={`${description}${rate ? ' Entered as a share: 0.3 means 30%.' : ''}`}>
                    <input name={`t_${key}`} type="number" required min={0} max={rate ? 1 : undefined} step={rate ? 0.01 : key.startsWith('min_spend') ? 'any' : 1} defaultValue={settings.thresholds[key]} disabled={!admin} className={`${INPUT} max-w-32`} />
                  </Field>
                </div>
              )
            })}
          </div>
          {admin ? <div><button type="submit" className={BUTTON_PRIMARY}>Save thresholds</button></div> : <ReadOnly />}
        </form>
      </Panel>

      <Panel id="rhythm" title="Weekly operating rhythm" note="The agency's standing week. The weekly rhythm automation creates these as tasks on Monday, when it is switched on.">
        <form action={saveRhythm} className="flex flex-col gap-3">
          {rhythm.length ? (
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead><tr><th className={TH}>Day</th><th className={TH}>Title</th><th className={TH}>What is done</th></tr></thead>
                <tbody>
                  {rhythm.map((row, i) => (
                    <tr key={i}>
                      <td className={TD}>
                        <select name="day" aria-label="Day" defaultValue={row.day} disabled={!admin} className={`${INPUT} min-w-32`}>
                          <option value="">Day…</option>
                          {[...DAYS, ...(row.day && !DAYS.includes(row.day) ? [row.day] : [])].map((d) => <option key={d} value={d}>{d}</option>)}
                        </select>
                      </td>
                      <td className={TD}><input name="title" aria-label="Title" maxLength={120} defaultValue={row.title} disabled={!admin} placeholder={row.title ? undefined : 'Add an entry'} className={`${INPUT} min-w-44`} /></td>
                      <td className={TD}><textarea name="body" aria-label="What is done" maxLength={1000} defaultValue={row.body} disabled={!admin} className={`${TEXTAREA} min-h-10 min-w-64`} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className={`text-sm ${MUTED}`}>No rhythm set.</p>}
          {admin ? (
            <div className="flex flex-wrap items-center gap-3"><button type="submit" className={BUTTON_PRIMARY}>Save rhythm</button><span className={`text-xs ${MUTED}`}>Clear the title and text of an entry to remove it. Save to get more empty rows.</span></div>
          ) : <ReadOnly />}
        </form>
      </Panel>
    </>
  )
}

// -------------------------------------------------------------------- team
async function Team({ context: { db, session, role } }: { context: Context }) {
  const staff = await list<Staff & { created_at: string }>(db.from('mkt_staff').select('user_id, role, active, created_at').order('created_at'), 'staff')
  const platformAdmin = Boolean(session.profile?.is_platform_admin)
  // Names resolve for platform admins; anyone else can read only their own profile, so the rest are shown as colleagues.
  const profiles = staff.length ? ((await db.from('profiles').select('id, email, full_name').in('id', staff.map((s) => s.user_id))).data ?? []) as { id: string; email: string | null; full_name: string | null }[] : []
  const shared = await peopleNames(db)
  const who = (id: string) => {
    const p = profiles.find((x) => x.id === id)
    if (!p && shared.has(id)) return { name: shared.get(id)!, email: null }
    return p ? { name: p.full_name || p.email || 'Unnamed', email: p.full_name ? p.email : null } : null
  }

  return (
    <>
      <Panel title="Marketing staff" note="Who can open the Marketing OS, and as what.">
        <div className="flex flex-col gap-3">
          <p className={`max-w-3xl text-sm ${MUTED}`}>
            Platform administrators are agency owners here without a row in this list: they always have every permission, and cannot be removed from this screen.
            Everyone else is listed below. Being marketing staff gives no access to any clinic&apos;s patients or to the platform console.
          </p>
          <p className="text-sm">You are signed in as <strong className="font-medium">{ROLE_LABELS[role]}</strong>{platformAdmin ? ' (platform administrator).' : '.'}</p>
          {staff.length ? (
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead><tr><th className={TH}>Person</th><th className={TH}>Role</th><th className={TH}>State</th><th className={TH}>Added</th>{platformAdmin ? <th className={TH}>Change</th> : null}</tr></thead>
                <tbody>
                  {staff.map((s) => {
                    const p = who(s.user_id)
                    return (
                      <tr key={s.user_id}>
                        <td className={TD}>
                          {p ? <>{p.name}{p.email ? <span className={`ml-2 text-xs ${MUTED}`}>{p.email}</span> : null}</> : <span className={MUTED}>A colleague <span className={CODE}>{s.user_id.slice(0, 8)}</span></span>}
                          {s.user_id === session.id ? <span className="ml-2"><Tag tone="info">You</Tag></span> : null}
                        </td>
                        <td className={`${TD} whitespace-nowrap`}>{ROLE_LABELS[s.role]}</td>
                        <td className={TD}>{s.active ? <Tag tone="good">Active</Tag> : <Tag>Deactivated</Tag>}</td>
                        <td className={`${TD} whitespace-nowrap`}>{fmtDate(s.created_at)}</td>
                        {platformAdmin ? (
                          <td className={TD}>
                            <div className="flex flex-wrap items-center gap-2">
                              <form action={changeStaff} className="flex items-center gap-2">
                                <input type="hidden" name="user_id" value={s.user_id} /><input type="hidden" name="active" value="1" />
                                <select name="role" aria-label="Role" defaultValue={s.role} className={`${INPUT} min-w-40`}>
                                  {(Object.keys(ROLE_LABELS) as MktRole[]).filter((r) => r !== 'owner' || s.role === 'owner').map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                                </select>
                                <button type="submit" className={BUTTON_SMALL}>{s.active ? 'Save role' : 'Reactivate'}</button>
                              </form>
                              {s.active ? (
                                <form action={changeStaff}>
                                  <input type="hidden" name="user_id" value={s.user_id} /><input type="hidden" name="role" value={s.role} /><input type="hidden" name="active" value="0" />
                                  <button type="submit" className={BUTTON_DANGER}>Deactivate</button>
                                </form>
                              ) : null}
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className={`text-sm ${MUTED}`}>Nobody is listed. Only platform administrators work here so far.</p>}
          {!platformAdmin && staff.some((s) => !who(s.user_id)) ? <p className={`text-xs ${MUTED}`}>Names are shown where you are allowed to read them. A platform administrator sees everyone&apos;s.</p> : null}
        </div>
      </Panel>

      {platformAdmin ? (
        <Panel title="Add a member of staff" note="The person must already have a login. This screen does not create users or send invitations.">
          <form action={addStaff} className="flex flex-wrap items-end gap-3">
            <Field label="E-mail address"><input name="email" type="email" required autoComplete="off" className={`${INPUT} min-w-64`} /></Field>
            <Field label="Role">
              <select name="role" required defaultValue="" className={INPUT}>
                <option value="" disabled>Choose…</option>
                {(Object.keys(ROLE_LABELS) as MktRole[]).filter((r) => r !== 'owner').map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
              </select>
            </Field>
            <button type="submit" className={BUTTON_PRIMARY}>Add</button>
          </form>
        </Panel>
      ) : (
        <Panel title="Changing the team"><p className={`text-sm ${MUTED}`}>Only a platform administrator can add, change or deactivate marketing staff. Ask the agency owner.</p></Panel>
      )}

      <Panel title="What each role can do" note="The database enforces this table; the screens only hide what it would refuse.">
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead>
              <tr><th className={TH}>Role</th><th className={TH}>Read</th>{PERMISSIONS.map(([key, label]) => <th key={key} className={TH}>{label}</th>)}</tr>
            </thead>
            <tbody>
              {(Object.keys(ROLE_LABELS) as MktRole[]).map((r) => (
                <tr key={r}>
                  <th scope="row" className={`${TD} whitespace-nowrap text-left font-normal`}>{ROLE_LABELS[r]}</th>
                  <td className={TD}>Yes</td>
                  {PERMISSIONS.map(([key]) => <td key={key} className={TD}>{roleCan(r, key) ? 'Yes' : <span className={MUTED}>No</span>}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className={`mt-3 ${GRID2}`}>{PERMISSIONS.map(([key, label, description]) => <Fact key={key} label={label}>{description}</Fact>)}</dl>
      </Panel>
    </>
  )
}

// ----------------------------------------------------------------- prompts
type PromptSnapshot = { fields?: { body?: string }; previous?: { body?: string } | null }

async function Prompts({ context: { db, can } }: { context: Context }) {
  const prompts = await list<Prompt>(db.from('mkt_prompts').select('*').order('code'), 'prompts')
  const versions = prompts.length
    ? await list<{ entity_id: string; version: number; snapshot: PromptSnapshot; note: string | null; created_by: string | null; created_at: string }>(
        db.from('mkt_versions').select('entity_id, version, snapshot, note, created_by, created_at').eq('entity_type', 'prompt').in('entity_id', prompts.map((p) => p.id)).order('version', { ascending: false }), 'versions')
    : []
  const name = await staffNames(db, versions.map((v) => v.created_by))
  const standard = prompts.find((p) => p.code === 'production_standard')
  const admin = can('admin')

  return (
    <>
      <Panel title="How prompts are used">
        <div className={`flex max-w-3xl flex-col gap-2 text-sm ${MUTED}`}>
          <p>
            A prompt here is an instruction text the agency maintains. Editing one makes a new version and returns it to draft; a draft is not used anywhere.
            Only an approved <span className={CODE}>production_standard</span> replaces the built-in production instruction, and only in briefs created after it was approved. Existing briefs keep the instruction they were written with.
          </p>
          <p>
            Right now new briefs use {standard?.status === 'approved' ? <>the approved <span className={CODE}>production_standard</span>, version {standard.version}.</> : 'the built-in production instruction, shown below.'}
          </p>
        </div>
        {standard?.status !== 'approved' ? (
          <details className="mt-3 rounded border border-[var(--color-line)]">
            <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Built-in production instruction (in use)</summary>
            <pre className="whitespace-pre-wrap break-words border-t border-[var(--color-line)] p-3 font-mono text-xs leading-5">{PRODUCTION_STANDARD}</pre>
          </details>
        ) : null}
      </Panel>

      {prompts.length ? prompts.map((p) => {
        const mine = versions.filter((v) => v.entity_id === p.id)
        const byVersion = new Map(mine.map((v) => [v.version, v]))
        const known = (v: number) => Boolean(byVersion.get(v)?.snapshot.fields ?? byVersion.get(v + 1)?.snapshot.previous)
        return (
          <Panel
            key={p.id}
            id={p.code}
            title={p.title}
            note={<><span className={CODE}>{p.code}</span> · version {p.version} · changed {fmtWhen(p.updated_at)}</>}
            actions={
              <>
                <StatusTag status={p.status} />
                {p.status === 'draft' && admin && can('publish_master') ? (
                  <form action={approvePrompt}>
                    <input type="hidden" name="id" value={p.id} /><input type="hidden" name="code" value={p.code} /><input type="hidden" name="version" value={p.version} />
                    <button type="submit" className={BUTTON_SMALL}>Approve version {p.version}</button>
                  </form>
                ) : null}
                {p.status === 'approved' && admin ? (
                  <form action={withdrawPrompt}>
                    <input type="hidden" name="id" value={p.id} /><input type="hidden" name="code" value={p.code} />
                    <button type="submit" className={BUTTON_SMALL}>Withdraw to draft</button>
                  </form>
                ) : null}
              </>
            }
          >
            <div className="flex flex-col gap-3">
              {p.purpose ? <p className={`text-sm ${MUTED}`}>{p.purpose}</p> : null}
              {admin ? (
                <form action={savePrompt} className="flex flex-col gap-3">
                  <input type="hidden" name="id" value={p.id} /><input type="hidden" name="code" value={p.code} />
                  <div className={GRID2}>
                    <Field label="Title"><input name="title" required defaultValue={p.title} className={INPUT} /></Field>
                    <Field label="Purpose"><input name="purpose" defaultValue={p.purpose} className={INPUT} /></Field>
                  </div>
                  <Field label="Prompt text"><textarea name="body" required defaultValue={p.body} className={`${TEXTAREA} min-h-56 font-mono text-xs`} /></Field>
                  {p.status === 'approved' ? <Caveat>This version is approved and in use. Saving a change makes version {p.version + 1} a draft, and the prompt stops being used until that draft is approved.</Caveat> : null}
                  <div><button type="submit" className={BUTTON}>Save as version {p.version + 1}</button></div>
                </form>
              ) : (
                <pre className="whitespace-pre-wrap break-words rounded border border-[var(--color-line)] p-3 font-mono text-xs leading-5">{p.body}</pre>
              )}
              {p.version > 1 ? (
                <details className="rounded border border-[var(--color-line)]">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Version history ({p.version})</summary>
                  <ul className="flex flex-col border-t border-[var(--color-line)]">
                    {Array.from({ length: p.version }, (_, i) => p.version - i).map((v) => {
                      const row = byVersion.get(v)
                      const body = row?.snapshot.fields?.body ?? byVersion.get(v + 1)?.snapshot.previous?.body
                      return (
                        <li key={v} className="flex flex-col gap-2 border-b border-[var(--color-line)] p-3 last:border-b-0">
                          <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="font-medium tabular-nums">v{v}</span>
                            {v === p.version ? <Tag tone="info">Current</Tag> : null}
                            <span className={`text-xs ${MUTED}`}>{row ? `${fmtWhen(row.created_at)} · ${name(row.created_by)}${row.note ? ` · ${row.note}` : ''}` : v === 1 ? 'First version' : 'Not recorded'}</span>
                            {v !== p.version && known(v) && admin ? (
                              <form action={restorePrompt}>
                                <input type="hidden" name="id" value={p.id} /><input type="hidden" name="code" value={p.code} /><input type="hidden" name="version" value={v} />
                                <button type="submit" className={BUTTON_SMALL}>Restore this version</button>
                              </form>
                            ) : null}
                          </div>
                          {v !== p.version && body ? (
                            <details><summary className={`cursor-pointer text-xs ${MUTED}`}>Show text</summary><pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs leading-5">{body}</pre></details>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                </details>
              ) : null}
            </div>
          </Panel>
        )
      }) : (
        <Empty action={<Link href="/marketing/playbooks" className={BUTTON}>Go to treatment playbooks</Link>}>
          No prompts are on file, so the built-in production instruction is used. The agency&apos;s prompts are loaded with the master library, as drafts.
        </Empty>
      )}
      {!admin ? <ReadOnly /> : null}
    </>
  )
}

// ------------------------------------------------------------- automations
async function Automations({ context: { db, can } }: { context: Context }) {
  const rows = await list<{ code: string; title: string; description: string; enabled: boolean; last_run_at: string | null; last_result: string | null }>(db.from('mkt_automations').select('*').order('title'), 'automations')
  const admin = can('admin')
  return (
    <Panel title="Automations" note="A fixed set of rules, each with a switch.">
      <div className="flex flex-col gap-3">
        <p className={`max-w-3xl text-sm ${MUTED}`}>
          These are fixed rules written in code, not a workflow builder: there is nothing to configure beyond on and off, and no way to add one from here.
          Each creates a task or a notification for a member of staff, or recomputes a list. None of them can spend money, change a budget, publish or pause an advertisement, send anything to a patient or a clinic, or send anything to an ad platform.
        </p>
        {rows.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Rule</th><th className={TH}>State</th><th className={TH}>Last run</th><th className={TH}>Last result</th>{admin ? <th className={TH}><span className="sr-only">Switch</span></th> : null}</tr></thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.code}>
                    <td className={`${TD} min-w-64`}><span className="font-medium">{a.title}</span><p className={`text-xs ${MUTED}`}>{a.description}</p></td>
                    <td className={TD}>{a.enabled ? <Tag tone="good">On</Tag> : <Tag>Off</Tag>}</td>
                    <td className={`${TD} whitespace-nowrap`}>{a.last_run_at ? fmtWhen(a.last_run_at) : <span className={MUTED}>Never run</span>}</td>
                    <td className={`${TD} min-w-40 break-words`}>{a.last_result ?? <span className={MUTED}>—</span>}</td>
                    {admin ? (
                      <td className={TD}>
                        <form action={setAutomation}>
                          <input type="hidden" name="code" value={a.code} /><input type="hidden" name="enabled" value={a.enabled ? '0' : '1'} />
                          <button type="submit" className={BUTTON_SMALL}>{a.enabled ? 'Switch off' : 'Switch on'}</button>
                        </form>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className={`text-sm ${MUTED}`}>No automations are defined in this database.</p>}
        <p className={`text-xs ${MUTED}`}>&ldquo;On&rdquo; means the rule may run. Whether it has run is the &ldquo;last run&rdquo; column: a rule that has never run has done nothing.</p>
        {!admin ? <ReadOnly /> : null}
      </div>
    </Panel>
  )
}

// ----------------------------------------------------------------- privacy
async function Privacy({ context: { db, can } }: { context: Context }) {
  const settings: Settings = await getSettings(db)
  const allowlist = settings.external_event_allowlist ?? []
  return (
    <>
      <Panel title="What the Marketing OS holds, and what it does not">
        <ul className="flex max-w-3xl list-disc flex-col gap-2 pl-5 text-sm">
          <li><strong className="font-medium">No patient-level data.</strong> No name, phone number, e-mail address, note or enquiry id is stored in any Marketing OS table.</li>
          <li><strong className="font-medium">Counts only from the CRM.</strong> The one bridge to a clinic&apos;s enquiries is a function (<span className={CODE}>mkt_funnel</span>) that returns how many enquiries reached each stage, per campaign and ad reference, for a period. It returns numbers, never rows about people.</li>
          <li><strong className="font-medium">Agency data only.</strong> What is stored is the agency&apos;s own work: playbooks, briefs, creative files, campaign plans, the spend and delivery figures a platform reported, experiments and learnings.</li>
          <li><strong className="font-medium">Nothing is sent to an ad platform.</strong> This module does not write to Meta, Google or any other platform: it cannot publish, pause, change a budget or report an outcome. No ad-platform credential is stored in its tables.</li>
          <li><strong className="font-medium">Staff only.</strong> Every table is readable by marketing staff alone. No clinic user can read any of it, and being marketing staff gives no access to a clinic&apos;s patients.</li>
          <li><strong className="font-medium">A patient&apos;s image needs a consent on file.</strong> A creative marked as containing a patient cannot be approved without a consent reference; the database refuses it.</li>
        </ul>
      </Panel>

      <Panel title="External outcome events allow-list" note="Which outcome events may ever be sent to an ad platform. Empty means nothing.">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Currently allowed:</span>
            {allowlist.length ? allowlist.map((e) => <span key={e} className={CODE}>{e}</span>) : <Tag tone="good">Nothing</Tag>}
          </div>
          <Caveat>
            Adding an entry here does not enable any sending. The Marketing OS sends nothing to any platform whatever this list says; the list exists so that the outcome of a legal and platform-policy review has somewhere to be recorded before any future integration is built.
            Do not add an entry until that review has been done for the specific event.
          </Caveat>
          {can('admin') ? (
            <form action={saveAllowlist} className="flex flex-col gap-3">
              <Field label="Allowed events" hint="One event name per line, lower case, for example lead_created. Leave empty for nothing.">
                <textarea name="allowlist" defaultValue={allowlist.join('\n')} className={`${TEXTAREA} max-w-md font-mono text-xs`} />
              </Field>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="reviewed" className="mt-0.5" />
                <span>The legal and platform-policy review for every event I am adding has been completed. <span className={MUTED}>(Needed only when adding.)</span></span>
              </label>
              <div><button type="submit" className={BUTTON}>Save allow-list</button></div>
            </form>
          ) : <ReadOnly />}
        </div>
      </Panel>
    </>
  )
}

// ------------------------------------------------------------------- views
async function Views({ context: { db } }: { context: Context }) {
  const views = await list<{ id: string; name: string; href: string; area: string; created_at: string }>(db.from('mkt_saved_views').select('id, name, href, area, created_at').order('created_at', { ascending: false }), 'saved views')
  return (
    <Panel title="Your saved views" note="Only you see these. A saved view is a link to a page with its filters.">
      {views.length ? (
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead><tr><th className={TH}>Name</th><th className={TH}>Area</th><th className={TH}>Saved</th><th className={TH}><span className="sr-only">Remove</span></th></tr></thead>
            <tbody>
              {views.map((v) => (
                <tr key={v.id}>
                  <td className={TD}><Link href={v.href.startsWith('/marketing') ? v.href : '/marketing'} className={LINK}>{v.name}</Link></td>
                  <td className={TD}>{humanise(v.area)}</td>
                  <td className={`${TD} whitespace-nowrap`}>{fmtDate(v.created_at)}</td>
                  <td className={TD}>
                    <form action={removeView}>
                      <input type="hidden" name="id" value={v.id} /><input type="hidden" name="back" value={`${BASE}?tab=views`} />
                      <button type="submit" className={BUTTON_DANGER} aria-label={`Remove the saved view ${v.name}`}>Remove</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>You have no saved views. Open any list, set its filters, and use &ldquo;Save view&rdquo; at the top of the page to keep it in the sidebar.</Empty>
      )}
    </Panel>
  )
}
