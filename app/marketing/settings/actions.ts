'use server'

import { lines, run, text } from '@/lib/marketing/actions'
import { UnknownJobError, loadJobs, runJobs, type JobReport } from '@/lib/marketing/jobs'
import { hhmm, nextDue } from '@/lib/marketing/schedule'
import { MarketingError, getSettings, log, must, saveVersion, type Db } from '@/lib/marketing/service'
import { ROLE_LABELS, type MktRole, type Prompt, type Settings } from '@/lib/marketing/types'

/**
 * Settings of the Marketing OS. The database decides who may change them
 * (mkt_can('admin') on the settings, prompts and automations; platform admins
 * alone on mkt_staff); the permission named on each action is the same rule,
 * asked early so that a refusal comes with a sentence.
 *
 * Nothing in this file can switch on a way of spending money or of sending
 * anything to an ad platform. There is no such switch in the module.
 */

const BACK = '/marketing/settings'

async function saveSettings(db: Db, userId: string, patch: Partial<Settings>, action: string, detail: Record<string, unknown>): Promise<void> {
  await must(db.from('mkt_settings').update({ ...patch, updated_by: userId, updated_at: new Date().toISOString() }).eq('id', true).select().single(), 'settings')
  await log(db, action, { type: 'settings' }, detail)
}

const number = (raw: string, what: string): number => {
  const n = Number(raw.replace(',', '.'))
  if (raw === '' || !Number.isFinite(n) || n < 0) throw new MarketingError(`${what}: "${raw}" is not a valid number.`)
  return n
}

// ----------------------------------------------------------------- general
export async function saveGeneral(form: FormData) {
  await run(`${BACK}?tab=general`, 'admin', async ({ db, session }) => {
    const methodology_name = text(form, 'methodology_name')
    const agency_code = text(form, 'agency_code').toUpperCase()
    if (!methodology_name) throw new MarketingError('Give the methodology a name.')
    if (!/^[A-Z0-9]{2,6}$/.test(agency_code)) throw new MarketingError('The agency code is 2-6 capital letters or digits.')
    const before = await getSettings(db)
    await saveSettings(db, session.id, { methodology_name, agency_code }, 'settings.general_saved', { agency_code_changed: before.agency_code !== agency_code })
    return { ok: before.agency_code !== agency_code ? 'Saved. New creative names use the new agency code; existing names are not rewritten.' : 'Saved.' }
  })
}

export async function saveHeuristics(form: FormData) {
  await run(`${BACK}?tab=general#heuristics`, 'admin', async ({ db, session }) => {
    const col = (name: string) => form.getAll(name).map((v) => String(v).trim())
    const [monthly, min, max] = [col('monthly'), col('min'), col('max')]
    const rows: Settings['budget_heuristics'] = []
    monthly.forEach((m, i) => {
      // A row with every cell empty is the blank "add" row, or a row being removed.
      if (!m && !min[i] && !max[i]) return
      const row = { monthly: number(m, 'Monthly budget'), min: number(min[i] ?? '', 'Fewest concepts'), max: number(max[i] ?? '', 'Most concepts') }
      if (!Number.isInteger(row.min) || !Number.isInteger(row.max) || row.min < 1) throw new MarketingError('Concept counts are whole numbers of at least 1.')
      if (row.max < row.min) throw new MarketingError(`At a budget of ${row.monthly}, the most concepts cannot be fewer than the fewest.`)
      rows.push(row)
    })
    if (new Set(rows.map((r) => r.monthly)).size !== rows.length) throw new MarketingError('Two rows have the same monthly budget.')
    rows.sort((a, b) => a.monthly - b.monthly)
    await saveSettings(db, session.id, { budget_heuristics: rows }, 'settings.heuristics_saved', { rows: rows.length })
    return { ok: 'Budget heuristics saved.' }
  })
}

export async function saveThresholds(form: FormData) {
  await run(`${BACK}?tab=general#thresholds`, 'admin', async ({ db, session }) => {
    const before = await getSettings(db)
    const thresholds: Record<string, number> = { ...before.thresholds }
    const changed: string[] = []
    for (const key of form.getAll('key').map(String)) {
      // Only keys the settings already hold: the form cannot invent a threshold nothing reads.
      if (!(key in thresholds)) continue
      const value = number(text(form, `t_${key}`), key.replaceAll('_', ' '))
      if (key.endsWith('_rate') && value > 1) throw new MarketingError(`${key.replaceAll('_', ' ')} is a share between 0 and 1 (0.3 means 30%).`)
      if (!key.endsWith('_rate') && !key.startsWith('min_spend') && !Number.isInteger(value)) throw new MarketingError(`${key.replaceAll('_', ' ')} is a whole number.`)
      if (thresholds[key] !== value) changed.push(key)
      thresholds[key] = value
    }
    if (!changed.length) return { ok: 'Nothing was changed.' }
    await saveSettings(db, session.id, { thresholds }, 'settings.thresholds_saved', { changed })
    return { ok: 'Thresholds saved. Suggestions made from now on use them; recorded evaluations keep the figures they were made on.' }
  })
}

export async function saveRhythm(form: FormData) {
  await run(`${BACK}?tab=general#rhythm`, 'admin', async ({ db, session }) => {
    const col = (name: string) => form.getAll(name).map((v) => String(v).trim())
    const [day, title, body] = [col('day'), col('title'), col('body')]
    const rows: Settings['weekly_rhythm'] = []
    title.forEach((t, i) => {
      if (!t && !(body[i] ?? '')) return
      if (!t) throw new MarketingError('Each rhythm entry needs a title.')
      if (!day[i]) throw new MarketingError(`Choose a day for "${t}".`)
      rows.push({ day: day[i], title: t.slice(0, 120), body: (body[i] ?? '').slice(0, 1000) })
    })
    await saveSettings(db, session.id, { weekly_rhythm: rows }, 'settings.rhythm_saved', { rows: rows.length })
    return { ok: 'Weekly rhythm saved.' }
  })
}

// ----------------------------------------------------------------- privacy
/**
 * The list of outcome events that may one day be sent to an ad platform. It is
 * a record of a decision, not a switch: nothing in the Marketing OS reads it
 * in order to send anything.
 */
export async function saveAllowlist(form: FormData) {
  await run(`${BACK}?tab=privacy`, 'admin', async ({ db, session }) => {
    const entries = [...new Set(lines(form, 'allowlist').map((e) => e.toLowerCase()))]
    const bad = entries.find((e) => !/^[a-z][a-z0-9_]{1,39}$/.test(e))
    if (bad) throw new MarketingError(`"${bad}" is not an event name. Use lower-case letters, digits and underscores, for example lead_created.`)
    const before = await getSettings(db)
    const added = entries.filter((e) => !(before.external_event_allowlist ?? []).includes(e))
    if (added.length && text(form, 'reviewed') !== 'on') throw new MarketingError('Confirm that the legal and platform-policy review has been done before adding an event.')
    await saveSettings(db, session.id, { external_event_allowlist: entries }, 'settings.allowlist_saved', { entries, added })
    return { ok: 'Allow-list saved. Nothing is sent: this records a decision only.' }
  })
}

// -------------------------------------------------------------------- team
const isRole = (role: string): role is MktRole => role in ROLE_LABELS

/** mkt_staff is written by platform admins only; the database says so, and so does this. */
function requirePlatformAdmin(session: { profile: { is_platform_admin?: boolean } | null }): void {
  if (!session.profile?.is_platform_admin) throw new MarketingError('Only a platform administrator can change who is marketing staff.')
}

export async function addStaff(form: FormData) {
  await run(`${BACK}?tab=team`, 'admin', async ({ db, session }) => {
    requirePlatformAdmin(session)
    const email = text(form, 'email').toLowerCase()
    const role = text(form, 'role')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new MarketingError('Enter the person\'s e-mail address.')
    if (!isRole(role)) throw new MarketingError('Choose a role.')
    const profile = (await must(db.from('profiles').select('id, is_platform_admin').ilike('email', email.replace(/[%_\\]/g, '\\$&')).maybeSingle(), 'profile')) as { id: string; is_platform_admin: boolean } | null
    // The Marketing OS does not create logins. The person must already have one.
    if (!profile) throw new MarketingError('Nobody has a login with that address. Create the user in the platform console first, then add them here.')
    if (profile.is_platform_admin) throw new MarketingError('That person is a platform administrator and is already an owner here. They need no row.')
    const existing = (await must(db.from('mkt_staff').select('user_id').eq('user_id', profile.id).maybeSingle(), 'staff')) as { user_id: string } | null
    if (existing) await must(db.from('mkt_staff').update({ role, active: true }).eq('user_id', profile.id).select(), 'staff')
    else await must(db.from('mkt_staff').insert({ user_id: profile.id, role }), 'staff')
    await log(db, 'staff.added', { type: 'staff', id: profile.id }, { role })
    return { ok: `Added as ${ROLE_LABELS[role].toLowerCase()}.` }
  })
}

export async function changeStaff(form: FormData) {
  await run(`${BACK}?tab=team`, 'admin', async ({ db, session }) => {
    requirePlatformAdmin(session)
    const userId = text(form, 'user_id')
    const role = text(form, 'role')
    const active = text(form, 'active') !== '0'
    if (!isRole(role)) throw new MarketingError('Choose a role.')
    await must(db.from('mkt_staff').update({ role, active }).eq('user_id', userId).select().single(), 'staff')
    await log(db, active ? 'staff.changed' : 'staff.deactivated', { type: 'staff', id: userId }, { role, active })
    return { ok: active ? 'Saved.' : 'Deactivated. They can no longer open the Marketing OS; their past work stays attributed to them.' }
  })
}

// ----------------------------------------------------------------- prompts
type PromptFields = Pick<Prompt, 'title' | 'purpose' | 'body'>
const promptFields = (p: Prompt): PromptFields => ({ title: p.title, purpose: p.purpose, body: p.body })

async function loadPrompt(db: Db, id: string): Promise<Prompt> {
  const row = (await must(db.from('mkt_prompts').select('*').eq('id', id).maybeSingle(), 'prompt')) as unknown as Prompt | null
  if (!row) throw new MarketingError('That prompt does not exist.')
  return row
}

/** A changed prompt is a new version and a draft: approval was of the old words. */
async function writePrompt(db: Db, userId: string, row: Prompt, next: PromptFields, note: string): Promise<number> {
  const version = row.version + 1
  await must(db.from('mkt_prompts').update({ ...next, version, status: 'draft', approved_by: null, updated_by: userId, updated_at: new Date().toISOString() }).eq('id', row.id).eq('version', row.version).select().single(), 'prompt')
  await saveVersion(db, 'prompt', row.id, version, { fields: next, previous: promptFields(row) }, note)
  return version
}

export async function savePrompt(form: FormData) {
  const id = text(form, 'id')
  await run(`${BACK}?tab=prompts#${text(form, 'code')}`, 'admin', async ({ db, session }) => {
    const row = await loadPrompt(db, id)
    const next: PromptFields = { title: text(form, 'title') || row.title, purpose: text(form, 'purpose'), body: text(form, 'body') }
    if (!next.body) throw new MarketingError('A prompt cannot be empty.')
    if (JSON.stringify(next) === JSON.stringify(promptFields(row))) return { ok: 'Nothing was changed.' }
    const version = await writePrompt(db, session.id, row, next, 'Edited')
    await log(db, 'prompt.edited', { type: 'prompt', id }, { code: row.code, version, was_approved: row.status === 'approved' })
    return { ok: `Saved as version ${version}, as a draft. It is not used until it is approved.` }
  })
}

export async function restorePrompt(form: FormData) {
  const id = text(form, 'id')
  await run(`${BACK}?tab=prompts#${text(form, 'code')}`, 'admin', async ({ db, session }) => {
    const row = await loadPrompt(db, id)
    const wanted = Number(text(form, 'version'))
    if (!Number.isInteger(wanted) || wanted < 1 || wanted >= row.version) throw new MarketingError('Choose an earlier version to restore.')
    const rows = (await must(db.from('mkt_versions').select('version, snapshot').eq('entity_type', 'prompt').eq('entity_id', id).in('version', [wanted, wanted + 1]), 'versions')) as { version: number; snapshot: { fields?: PromptFields; previous?: PromptFields | null } }[] | null
    const old = rows?.find((r) => r.version === wanted)?.snapshot.fields ?? rows?.find((r) => r.version === wanted + 1)?.snapshot.previous
    if (!old) throw new MarketingError(`Version ${wanted} was not recorded, so it cannot be restored.`)
    if (JSON.stringify({ ...promptFields(row), ...old }) === JSON.stringify(promptFields(row))) return { ok: `The prompt already reads as version ${wanted} did.` }
    const version = await writePrompt(db, session.id, row, { ...promptFields(row), ...old }, `Restored from version ${wanted}`)
    await log(db, 'prompt.restored', { type: 'prompt', id }, { code: row.code, version, from: wanted })
    return { ok: `Version ${wanted} restored as version ${version}, as a draft.` }
  })
}

export async function approvePrompt(form: FormData) {
  const id = text(form, 'id')
  await run(`${BACK}?tab=prompts#${text(form, 'code')}`, 'publish_master', async ({ db, session }) => {
    const row = await loadPrompt(db, id)
    if (row.status === 'approved') return
    if (String(row.version) !== text(form, 'version')) throw new MarketingError('The prompt was edited while you were reading it. Read the current version, then approve.')
    await must(db.from('mkt_prompts').update({ status: 'approved', approved_by: session.id, updated_at: new Date().toISOString() }).eq('id', id).eq('version', row.version).select().single(), 'prompt')
    await log(db, 'prompt.approved', { type: 'prompt', id }, { code: row.code, version: row.version })
    return { ok: `Version ${row.version} approved.${row.code === 'production_standard' ? ' Briefs created from now on use it; existing briefs keep the instruction they were written with.' : ''}` }
  })
}

/** Stop using an approved prompt without losing it: back to draft, and the built-in standard applies again. */
export async function withdrawPrompt(form: FormData) {
  const id = text(form, 'id')
  await run(`${BACK}?tab=prompts#${text(form, 'code')}`, 'admin', async ({ db, session }) => {
    const row = await loadPrompt(db, id)
    if (row.status !== 'approved') return
    await must(db.from('mkt_prompts').update({ status: 'draft', approved_by: null, updated_by: session.id, updated_at: new Date().toISOString() }).eq('id', id).select().single(), 'prompt')
    await log(db, 'prompt.withdrawn', { type: 'prompt', id }, { code: row.code, version: row.version })
    return { ok: 'Withdrawn to draft.' }
  })
}

// ------------------------------------------------------------- automations
export async function setAutomation(form: FormData) {
  await run(`${BACK}?tab=automations`, 'admin', async ({ db, session }) => {
    const code = text(form, 'code')
    const enabled = text(form, 'enabled') === '1'
    await must(db.from('mkt_automations').update({ enabled, updated_by: session.id }).eq('code', code).select().single(), 'automation')
    await log(db, enabled ? 'automation.enabled' : 'automation.disabled', { type: 'automation' }, { code })
    return { ok: enabled ? 'Switched on.' : 'Switched off. Tasks it already created are not removed.' }
  })
}

/**
 * When a rule or job runs. One shape at a time (the table's constraints insist
 * too): every N minutes (30 at least, because the worker is pinged every 15),
 * daily at a local time, monthly on a day at a time, or manual only.
 */
export async function saveSchedule(form: FormData) {
  await run(`${BACK}?tab=automations`, 'admin', async ({ db, session }) => {
    const code = text(form, 'code')
    const job = (await loadJobs(db)).find((j) => j.code === code)
    if (!job) throw new MarketingError('That automation does not exist.')
    const shape = text(form, 'shape')
    const patch = { interval_minutes: null as number | null, daily_at: null as string | null, monthly_on: null as number | null }
    if (shape === 'interval') {
      const minutes = Number(text(form, 'interval_minutes'))
      if (!Number.isInteger(minutes) || minutes < 30 || minutes > 10080) throw new MarketingError('The interval is a whole number of minutes from 30 to 10080 (one week).')
      patch.interval_minutes = minutes
    } else if (shape === 'daily' || shape === 'monthly') {
      const time = hhmm(text(form, 'daily_at'))
      if (!time) throw new MarketingError('Give the time as HH:MM, for example 08:00.')
      patch.daily_at = time
      if (shape === 'monthly') {
        const day = Number(text(form, 'monthly_on'))
        if (!Number.isInteger(day) || day < 1 || day > 31) throw new MarketingError('The day of the month is a number from 1 to 31 (a shorter month runs on its last day).')
        patch.monthly_on = day
      }
    } else if (shape !== 'manual') throw new MarketingError('Choose how often it runs.')
    const next = nextDue({ ...job, ...patch }, new Date())
    await must(db.from('mkt_automations').update({ ...patch, next_due_at: next, updated_by: session.id }).eq('code', code).select().single(), 'automation')
    await log(db, 'automation.rescheduled', { type: 'automation' }, { code, shape, interval_minutes: patch.interval_minutes, daily_at: patch.daily_at, monthly_on: patch.monthly_on })
    return { ok: shape === 'manual' ? 'Saved: it now runs only when someone presses "Run now".' : 'Schedule saved.' }
  })
}

/**
 * Run one rule or job now, as the signed-in admin, through the same path the
 * worker uses: its switch, its connection and the claim all apply, so this
 * cannot run something twice at once or before its connection is verified.
 */
export async function runJobNow(form: FormData) {
  await run(`${BACK}?tab=automations`, 'admin', async ({ db, session }) => {
    const code = text(form, 'code')
    let report: JobReport | undefined
    try {
      ;[report] = await runJobs(db, { only: code, actor: session.id })
    } catch (err) {
      if (err instanceof UnknownJobError) throw new MarketingError('That automation does not exist.')
      throw err
    }
    if (!report) throw new MarketingError('That automation does not exist.')
    if (report.status === 'paused') throw new MarketingError('All scheduled jobs are paused. Resume them first.')
    if (report.status === 'disabled') throw new MarketingError('It is switched off. Switch it on first.')
    if (report.status === 'waiting') throw new MarketingError(`Not run: ${report.result?.replace(/^waiting:\s*/, '')}. It runs once the connection is verified live on the Integration Centre.`)
    if (report.status === 'busy') throw new MarketingError('It is running already. Try again in a few minutes.')
    if (report.status === 'unknown') throw new MarketingError('There is no code behind that row, so there is nothing to run.')
    if (report.status === 'failed' || report.status === 'timeout') throw new MarketingError(`It ran and failed: ${report.result ?? 'no detail'}.`)
    return { ok: `Ran: ${report.result ?? 'done'}.` }
  })
}

/** Pause or resume every scheduled job at once. While paused nothing runs, by schedule or by "Run now". */
export async function setJobsPaused(form: FormData) {
  await run(`${BACK}?tab=automations`, 'admin', async ({ db, session }) => {
    const paused = text(form, 'paused') === '1'
    await must(db.from('mkt_settings').update({ jobs_paused: paused, updated_by: session.id, updated_at: new Date().toISOString() }).eq('id', true).select().single(), 'settings')
    await log(db, paused ? 'automation.paused' : 'automation.resumed', { type: 'settings' }, { jobs_paused: paused })
    return { ok: paused ? 'All scheduled jobs are paused. Nothing runs until they are resumed.' : 'Resumed. Jobs that are due run on the next call of the worker.' }
  })
}
