import { aiStatus } from './ai/provider'
import { RULES } from './automations'
import { adLibraryFromEnv, type AdLibraryProvider } from './integrations/adlibrary'
import { generationProviderFromEnv } from './integrations/higgsfield'
import { lookbackDays, metaFromEnv, type AdsProvider } from './integrations/meta'
import { syncMeta } from './integrations/meta-sync'
import { addDays, explainError, normaliseError, type Env } from './integrations/types'
import { hhmm, isDue, localDay, nextDue, type Schedule } from './schedule'
import { list, log, must, type Db } from './service'
import type { Staff } from './types'

/**
 * The scheduled operations of the Marketing OS: the fixed rules of
 * automations.ts plus a few jobs (the Meta sync, reminders, health checks),
 * each a row of mkt_automations with a switch and a schedule. Not a workflow
 * builder: every job is a function in this file or in RULES, reviewed as code.
 *
 * One path runs them all, whoever asks:
 *
 *   - the worker route (/api/v1/marketing/run), pinged by pg_cron every 15
 *     minutes, with the service role because a schedule has no user;
 *   - "Run now" on Settings > Automations, as the signed-in admin under row
 *     level security.
 *
 * So everything here takes a `Db` and works with either: it writes only what a
 * marketing admin may write, and claiming a run (mkt_claim_job) checks for the
 * service role or the admin permission inside the database.
 *
 * For each enabled job that is due:
 *   1. its connection, if it needs one, must be configured AND verified live by
 *      a person: an ok live verify or sync run that someone started. A fixture
 *      run never counts, and neither does the worker's own health check.
 *      Otherwise it is marked "waiting" and its last run is NOT advanced, so it
 *      runs as soon as the connection is verified.
 *   2. it is claimed with one conditional update, so two overlapping calls
 *      cannot run it twice; a crashed run's lock expires after 15 minutes,
 *      which is longer than the worker can live (maxDuration 300 seconds).
 *   3. it runs within the call's time budget, its errors caught;
 *   4. its result (counts and codes, never a record's contents) and next due
 *      time are stored, and the lock released.
 *
 * Every job is idempotent: running it twice in a row makes nothing new. Rules
 * keep their dedupe keys; reminders and alerts are recorded in mkt_activity
 * before they are sent, keyed by person (or provider) and day.
 *
 * Nothing here publishes, spends or sends anything outside the application.
 * Meta is read. Notifications are in-app rows. No e-mail, no ad platform write.
 */

export type Connection = 'meta' | 'ai' | 'higgsfield' | 'adlibrary'
export const CONNECTIONS: Connection[] = ['meta', 'adlibrary', 'ai', 'higgsfield']
export const CONNECTION_LABELS: Record<Connection, string> = { meta: 'Meta', adlibrary: 'Meta Ad Library', ai: 'AI provider', higgsfield: 'Higgsfield' }
/** The `provider` its runs carry in mkt_sync_runs. */
export const CONNECTION_PROVIDER: Record<Connection, string> = { meta: 'meta', adlibrary: 'meta_ad_library', ai: 'ai', higgsfield: 'higgsfield' }

export interface Job extends Schedule {
  code: string
  title: string
  description: string
  kind: 'rule' | 'job'
  enabled: boolean
  requires: Connection | null
  locked_until: string | null
  next_due_at: string | null
  last_status: 'ok' | 'failed' | 'waiting' | null
  last_result: string | null
  last_duration_ms: number | null
}

/** Where the outside services come from. The environment in production; a test injects fixtures. */
export interface Adapters {
  meta(): { provider: AdsProvider; secrets: string[] } | null
  adLibrary(): { provider: AdLibraryProvider; secrets: string[] } | null
  configured(connection: Connection): boolean
}

export function envAdapters(env: Env = process.env): Adapters {
  return {
    meta: () => {
      const m = metaFromEnv(env)
      return m.provider ? { provider: m.provider, secrets: [m.token] } : null
    },
    adLibrary: () => {
      const a = adLibraryFromEnv(env)
      return a.provider ? { provider: a.provider, secrets: [a.token] } : null
    },
    configured: (c) => {
      if (c === 'meta') return Boolean(metaFromEnv(env).provider)
      if (c === 'adlibrary') return Boolean(adLibraryFromEnv(env).provider)
      if (c === 'ai') return aiStatus(env).on
      return Boolean(generationProviderFromEnv(env).provider)
    },
  }
}

export type JobStatus = 'ok' | 'failed' | 'waiting' | 'not_due' | 'disabled' | 'busy' | 'would_run' | 'deferred' | 'timeout' | 'unknown' | 'paused'

export interface JobReport {
  code: string
  kind: 'rule' | 'job'
  status: JobStatus
  /** Counts and codes only. */
  result: string | null
  next_due_at: string | null
  duration_ms?: number
}

interface JobContext {
  db: Db
  job: Job
  now: Date
  /** The local day in the job's timezone: what "today" means to the rules and reminders. */
  today: string
  /** The UTC day, as the Meta sync has always used it. */
  utcToday: string
  env: Env
  adapters: Adapters
  actor: string | null
  /** Epoch ms after which a long job starts no new unit of work. */
  deadline: number
}

interface Outcome { status: 'ok' | 'failed'; result: string }
type JobFn = (ctx: JobContext) => Promise<Outcome>

const OPEN_TASK = ['todo', 'doing', 'in_review']
const APPROVER_ROLES = ['owner', 'director', 'strategist']
const ADMIN_ROLES = ['owner', 'director']

// -------------------------------------------------------------------- rules
function ruleJob(code: string): JobFn {
  return async ({ db, today }) => {
    const o = await RULES[code]({ db, today, dryRun: false })
    return { status: 'ok', result: `ok: ${o.applied} applied of ${o.planned} due` }
  }
}

// --------------------------------------------------------------------- meta
async function metaJob(ctx: JobContext, window: 'lookback' | 14): Promise<Outcome> {
  const meta = ctx.adapters.meta()
  if (!meta) return { status: 'failed', result: 'failed: meta not configured' }
  const clients = (await list<{ id: string; code: string; status: string; meta_ad_account: string | null; meta_sync_enabled: boolean | null }>(
    ctx.db.from('mkt_clients').select('id, code, status, meta_ad_account, meta_sync_enabled').not('meta_ad_account', 'is', null), 'clients'))
    // Switched off for a client is off: a schedule does not override an admin's choice.
    .filter((c) => c.meta_ad_account && c.status !== 'archived' && c.meta_sync_enabled !== false)
  let done = 0, ok = 0, failed = 0, figures = 0
  for (const client of clients) {
    // Clients not reached in this call are read on the next run; nothing is half-written for them.
    if (Date.now() > ctx.deadline) break
    const range = window === 14 ? { since: addDays(ctx.utcToday, -13), until: ctx.utcToday } : { lookbackDays: lookbackDays(ctx.env) }
    // One client's failure is recorded on its own run row and does not stop the next client.
    const result = await syncMeta(ctx.db, meta.provider, client, { ...range, mode: meta.provider.mode, kind: 'sync', startedBy: ctx.actor, today: ctx.utcToday, secrets: meta.secrets })
    done++
    if (result.status === 'ok') {
      ok++
      figures += result.stats?.figures_written ?? 0
    } else failed++
  }
  const partial = done < clients.length ? `; time budget reached after ${done}` : ''
  return { status: failed ? 'failed' : 'ok', result: `${failed ? 'failed' : 'ok'}: ${clients.length} clients, ${ok} synced, ${failed} failed, ${figures} figures${partial}` }
}

// ---------------------------------------------------------------- reminders
/** People already told under `action` today, from the activity log (a notification is readable only by its recipient). */
async function toldToday(db: Db, action: string, today: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  // A window on the activity log's own clock, wide enough for any timezone's day; the day itself is matched exactly.
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString()
  const rows = await list<{ entity_id: string | null; detail: { day?: string } | null }>(
    db.from('mkt_activity').select('entity_id, detail').eq('action', action).in('entity_id', ids).gte('created_at', since), 'activity')
  return new Set(rows.filter((r) => r.detail?.day === today && r.entity_id).map((r) => r.entity_id!))
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

async function reminders(ctx: JobContext): Promise<Outcome> {
  const { db, today } = ctx
  const [tasks, staff, assets, briefs, offers, reports, campaigns] = await Promise.all([
    list<{ assignee_id: string | null; due_date: string | null }>(db.from('mkt_tasks').select('assignee_id, due_date').in('status', OPEN_TASK).lte('due_date', today).not('assignee_id', 'is', null), 'tasks'),
    list<Staff>(db.from('mkt_staff').select('*'), 'staff'),
    list<{ id: string }>(db.from('mkt_assets').select('id').eq('status', 'in_review'), 'assets'),
    list<{ id: string }>(db.from('mkt_briefs').select('id').eq('status', 'in_review'), 'briefs'),
    list<{ id: string }>(db.from('mkt_offers').select('id').eq('status', 'in_review'), 'offers'),
    list<{ id: string }>(db.from('mkt_reports').select('id').eq('status', 'in_review'), 'reports'),
    list<{ id: string }>(db.from('mkt_campaigns').select('id').eq('status', 'awaiting_approval'), 'campaigns'),
  ])
  const inactive = new Set(staff.filter((s) => !s.active).map((s) => s.user_id))
  const awaiting = assets.length + briefs.length + offers.length + reports.length + campaigns.length
  const people = new Map<string, { overdue: number; dueToday: number; approvals: number }>()
  const entry = (id: string) => people.get(id) ?? people.set(id, { overdue: 0, dueToday: 0, approvals: 0 }).get(id)!
  for (const t of tasks) {
    if (!t.assignee_id || !t.due_date) continue
    if (t.due_date < today) entry(t.assignee_id).overdue++
    else if (t.due_date === today) entry(t.assignee_id).dueToday++
  }
  if (awaiting) for (const s of staff.filter((x) => x.active && APPROVER_ROLES.includes(x.role))) entry(s.user_id).approvals = awaiting
  const recipients = [...people.keys()].filter((id) => !inactive.has(id))
  const told = await toldToday(db, 'automation.reminder_sent', today, recipients)
  let sent = 0
  for (const id of recipients.filter((r) => !told.has(r))) {
    const p = people.get(id)!
    const parts = [
      p.overdue ? plural(p.overdue, 'overdue task', 'overdue tasks') : '',
      p.dueToday ? plural(p.dueToday, 'task due today', 'tasks due today') : '',
      p.approvals ? plural(p.approvals, 'item awaiting approval', 'items awaiting approval') : '',
    ].filter(Boolean)
    // Recorded first: if the notification then fails, the person misses one reminder rather than getting two.
    await must(db.from('mkt_activity').insert({ action: 'automation.reminder_sent', actor_kind: 'automation', entity_type: 'staff', entity_id: id, detail: { day: today, overdue: p.overdue, due_today: p.dueToday, approvals: p.approvals } }).select(), 'activity')
    await must(db.from('mkt_notifications').insert({ user_id: id, title: `Reminder: ${parts.join(', ')}`, href: p.overdue || p.dueToday ? '/marketing/my-work' : '/marketing/review', kind: 'reminder' }), 'notification')
    sent++
  }
  return { status: 'ok', result: `ok: ${sent} reminded, ${told.size} already reminded today` }
}

// ------------------------------------------------------------------- health
async function startRun(ctx: JobContext, provider: string, mode: 'live' | 'fixture', stats: Record<string, unknown> = {}): Promise<string> {
  const row = (await must(ctx.db.from('mkt_sync_runs').insert({ provider, kind: 'verify', mode, status: 'running', started_by: ctx.actor, stats }).select().single(), 'sync run')) as { id: string }
  return row.id
}

async function endRun(db: Db, id: string, patch: Record<string, unknown>): Promise<void> {
  await must(db.from('mkt_sync_runs').update({ ...patch, finished_at: new Date().toISOString() }).eq('id', id).select(), 'sync run')
}

// The country the Ad Library check asks about. The agency's clients are in Bulgaria; an empty answer still proves the call works.
const HEALTH_COUNTRY = 'BG'

async function integrationHealth(ctx: JobContext): Promise<Outcome> {
  const checked: string[] = []
  let failures = 0

  const meta = ctx.adapters.meta()
  if (meta) {
    const id = await startRun(ctx, 'meta', meta.provider.mode)
    try {
      const v = await meta.provider.verify(null)
      const stats = { permissions_granted: v.permissions.granted, permissions_missing: v.permissions.missing, account_checked: false, usage_pct: meta.provider.usagePct(), scheduled: true }
      // A token that answers but cannot read ads is not a working connection, exactly as "Test connection" judges it.
      if (v.permissions.missing.length) {
        await endRun(ctx.db, id, { status: 'failed', stats: { ...stats, error_kind: 'permission' }, error: `Permission denied: the token lacks ${v.permissions.missing.join(', ')}.` })
        failures++
        checked.push('meta failed:permission')
      } else {
        await endRun(ctx.db, id, { status: 'ok', stats })
        checked.push('meta ok')
      }
    } catch (err) {
      const normal = normaliseError(err, meta.secrets)
      await endRun(ctx.db, id, { status: 'failed', error: explainError(normal), stats: { error_kind: normal.kind, usage_pct: meta.provider.usagePct(), scheduled: true } })
      failures++
      checked.push(`meta failed:${normal.kind}`)
    }
  }

  const library = ctx.adapters.adLibrary()
  if (library) {
    const id = await startRun(ctx, 'meta_ad_library', library.provider.mode, { country: HEALTH_COUNTRY })
    try {
      const ads = await library.provider.search({ terms: 'dental', country: HEALTH_COUNTRY, limit: 1 })
      await endRun(ctx.db, id, { status: 'ok', stats: { country: HEALTH_COUNTRY, returned: ads.length, scheduled: true } })
      checked.push('meta_ad_library ok')
    } catch (err) {
      const normal = normaliseError(err, library.secrets)
      await endRun(ctx.db, id, { status: 'failed', error: explainError(normal), stats: { country: HEALTH_COUNTRY, error_kind: normal.kind, scheduled: true } })
      failures++
      checked.push(`meta_ad_library failed:${normal.kind}`)
    }
  }

  // Neither has a free, read-only check: a model call is billed, and Higgsfield answers only about a job. Said, not run.
  const noCheck = (['ai', 'higgsfield'] as const).filter((c) => ctx.adapters.configured(c))
  const tail = noCheck.length ? `; no read-only check: ${noCheck.join(', ')}` : ''
  if (!checked.length) return { status: 'ok', result: `ok: nothing configured to check${tail}` }
  return { status: failures ? 'failed' : 'ok', result: `${failures ? 'failed' : 'ok'}: ${checked.join(', ')}${tail}` }
}

async function credentialExpiry(ctx: JobContext): Promise<Outcome> {
  const { db, today } = ctx
  const failing: { provider: string; runId: string }[] = []
  for (const provider of [CONNECTION_PROVIDER.meta, CONNECTION_PROVIDER.adlibrary]) {
    const [latest] = await list<{ id: string; status: string; stats: { error_kind?: string } | null }>(
      db.from('mkt_sync_runs').select('id, status, stats').eq('provider', provider).eq('mode', 'live').in('kind', ['verify', 'sync']).in('status', ['ok', 'failed']).order('started_at', { ascending: false }).limit(1), 'sync runs')
    if (latest?.status === 'failed' && latest.stats?.error_kind === 'auth') failing.push({ provider, runId: latest.id })
  }
  const head = 'ok: expiry not reported by the provider API'
  if (!failing.length) return { status: 'ok', result: head }
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString()
  const told = new Set((await list<{ detail: { day?: string; provider?: string } | null }>(
    db.from('mkt_activity').select('detail').eq('action', 'automation.credential_auth_notified').gte('created_at', since), 'activity'))
    .filter((a) => a.detail?.day === today).map((a) => a.detail?.provider))
  const admins = (await list<Staff>(db.from('mkt_staff').select('*').eq('active', true).in('role', ADMIN_ROLES), 'staff')).map((s) => s.user_id)
  let notified = 0
  for (const f of failing.filter((x) => !told.has(x.provider))) {
    await must(db.from('mkt_activity').insert({ action: 'automation.credential_auth_notified', actor_kind: 'automation', entity_type: 'sync_run', entity_id: f.runId, detail: { day: today, provider: f.provider, notified: admins.length } }).select(), 'activity')
    if (admins.length) {
      await must(db.from('mkt_notifications').insert(admins.map((user_id) => ({ user_id, title: `The ${f.provider.replaceAll('_', ' ')} credential failed authentication: it may have expired`, href: '/marketing/integrations', kind: 'integration' }))), 'notifications')
    }
    notified++
  }
  return { status: 'ok', result: `${head}; ${failing.length} failing authentication, ${notified} notified today` }
}

// ----------------------------------------------------------------- registry
/** Every job with code behind it, in the order a worker call runs them: quick ones first, so a long sync cannot starve them. */
export const JOBS: Record<string, JobFn> = {
  ...Object.fromEntries(Object.keys(RULES).map((code) => [code, ruleJob(code)])),
  reminders,
  credential_expiry: credentialExpiry,
  integration_health: integrationHealth,
  meta_sync: (ctx) => metaJob(ctx, 'lookback'),
  meta_refresh_14d: (ctx) => metaJob(ctx, 14),
}
const ORDER = Object.keys(JOBS)

export function normaliseJob(row: Record<string, unknown>): Job {
  const r = row as unknown as Job
  return {
    ...r,
    kind: r.kind === 'job' ? 'job' : 'rule',
    daily_at: hhmm(r.daily_at),
    interval_minutes: r.interval_minutes === null || r.interval_minutes === undefined ? null : Number(r.interval_minutes),
    monthly_on: r.monthly_on === null || r.monthly_on === undefined ? null : Number(r.monthly_on),
    timezone: r.timezone || 'Europe/Sofia',
    requires: (CONNECTIONS as string[]).includes(String(r.requires)) ? r.requires : null,
  }
}

export async function loadJobs(db: Db): Promise<Job[]> {
  const rows = await list<Record<string, unknown>>(db.from('mkt_automations').select('*').order('code'), 'automations')
  const position = (code: string) => (ORDER.includes(code) ? ORDER.indexOf(code) : ORDER.length)
  return rows.map(normaliseJob).sort((a, b) => position(a.code) - position(b.code) || a.code.localeCompare(b.code))
}

/**
 * Which connections a PERSON has verified live: an ok live verify or sync that
 * somebody started from the Integration Centre. A fixture run never counts, and
 * neither does a check the worker ran itself (started_by is null): the scheduled
 * health check reports on a connection, it does not get to switch the syncs on.
 */
export async function verifiedConnections(db: Db): Promise<Set<Connection>> {
  const out = new Set<Connection>()
  for (const c of CONNECTIONS) {
    const found = await list<{ id: string }>(db.from('mkt_sync_runs').select('id').eq('provider', CONNECTION_PROVIDER[c]).eq('mode', 'live').eq('status', 'ok').in('kind', ['verify', 'sync']).not('started_by', 'is', null).limit(1), 'sync runs')
    if (found.length) out.add(c)
  }
  return out
}

/** Why a job may not run yet, or null when its connection is ready (or it needs none). */
export function waitingFor(job: Pick<Job, 'requires'>, adapters: Adapters, verified: Set<Connection>): string | null {
  if (!job.requires) return null
  const label = job.requires
  if (!adapters.configured(job.requires)) return `waiting: ${label} not configured`
  if (!verified.has(job.requires)) return `waiting: ${label} not verified`
  return null
}

export interface RunOptions {
  now?: Date
  /** Run this one job now, whether or not it is due (still subject to its switch, its connection and the claim). */
  only?: string
  /** Report what is due and would run; write nothing at all. */
  dryRun?: boolean
  actor?: string | null
  adapters?: Adapters
  env?: Env
  /** How long this call may spend running jobs. The worker lives 300 seconds; 240 leaves room to record results. */
  budgetMs?: number
  lockMinutes?: number
}

export class UnknownJobError extends Error {}

const withTimeout = <T,>(work: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> =>
  Promise.race([work, new Promise<typeof TIMEOUT>((resolve) => { const t = setTimeout(() => resolve(TIMEOUT), Math.max(0, ms)); (t as { unref?: () => void }).unref?.() })])
const TIMEOUT = Symbol('timeout')

/** Whether an administrator has paused every scheduled job (mkt_settings.jobs_paused). */
export async function jobsPaused(db: Db): Promise<boolean> {
  const row = (await must(db.from('mkt_settings').select('jobs_paused').eq('id', true).maybeSingle(), 'settings')) as { jobs_paused?: boolean } | null
  return row?.jobs_paused === true
}

/**
 * A code for a failure, never its text: the error kind of an integration, the
 * Postgres error code, or the name of what was being read or written.
 */
export function failureCode(err: unknown): string {
  const e = err as { kind?: unknown; code?: unknown; message?: unknown } | null
  const raw = typeof e?.kind === 'string' ? e.kind
    : typeof e?.code === 'string' && e.code ? e.code
    : typeof e?.message === 'string' && /^[a-z][a-z _-]{0,40}:/i.test(e.message) ? e.message.split(':')[0]
    : 'error'
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'error'
}

/** Run every due job once (or just `only`). Returns one report per job considered. */
export async function runJobs(db: Db, options: RunOptions = {}): Promise<JobReport[]> {
  const started = Date.now()
  const budget = options.budgetMs ?? 240_000
  const deadline = started + budget
  const env = options.env ?? process.env
  const adapters = options.adapters ?? envAdapters(env)
  const dryRun = Boolean(options.dryRun)
  let jobs = await loadJobs(db)
  if (options.only !== undefined) {
    jobs = jobs.filter((j) => j.code === options.only)
    if (!jobs.length) throw new UnknownJobError(`No job is called "${options.only}".`)
  }
  // Paused is paused: nothing is claimed, run or advanced, whether scheduled or asked for by name. The claim refuses too.
  if (await jobsPaused(db)) {
    const now = options.now ?? new Date()
    return jobs.map((j) => ({ code: j.code, kind: j.kind, status: 'paused' as const, result: 'paused: all scheduled jobs are paused', next_due_at: j.enabled ? nextDue(j, now) : null }))
  }
  const verified = await verifiedConnections(db)
  const reports: JobReport[] = []

  for (const job of jobs) {
    const now = options.now ?? new Date()
    const report: JobReport = { code: job.code, kind: job.kind, status: 'not_due', result: null, next_due_at: nextDue(job, now) }
    reports.push(report)
    if (!job.enabled) { report.status = 'disabled'; continue }
    const fn = JOBS[job.code]
    // A row with no code behind it does nothing: the table is the switchboard, not the logic.
    if (!fn) { report.status = 'unknown'; continue }
    if (options.only === undefined && !isDue(job, now)) continue

    const waiting = waitingFor(job, adapters, verified)
    if (waiting) {
      report.status = 'waiting'
      report.result = waiting
      if (!dryRun && (job.last_status !== 'waiting' || job.last_result !== waiting)) {
        // Not advanced: last_run_at stays, so the job is still due the moment its connection is verified.
        const { error } = await db.from('mkt_automations').update({ last_status: 'waiting', last_result: waiting }).eq('code', job.code)
        if (error) console.error('[marketing] job state not recorded', job.code, error.code)
      }
      continue
    }
    if (dryRun) { report.status = 'would_run'; continue }
    if (Date.now() > deadline) { report.status = 'deferred'; report.result = 'deferred: time budget used, runs on the next call'; continue }

    const { data: claimed, error: claimError } = await db.rpc('mkt_claim_job', { p_code: job.code, p_lock_minutes: options.lockMinutes ?? 15 })
    if (claimError) throw new Error(`claim ${job.code}: ${claimError.code ?? claimError.message}`)
    if (!Array.isArray(claimed) || !claimed.length) { report.status = 'busy'; report.result = 'busy: another run holds it'; continue }

    const t0 = Date.now()
    const ctx: JobContext = { db, job, now, today: localDay(now, job.timezone), utcToday: now.toISOString().slice(0, 10), env, adapters, actor: options.actor ?? null, deadline }
    let outcome: Outcome
    try {
      const raced = await withTimeout(fn(ctx), Math.max(1_000, deadline - Date.now() + 30_000))
      if (raced === TIMEOUT) {
        // The work may still be running, so the lock is left to expire rather than released.
        const { error } = await db.from('mkt_automations').update({ last_status: 'failed', last_result: 'failed: time budget exceeded' }).eq('code', job.code)
        if (error) console.error('[marketing] job state not recorded', job.code, error.code)
        report.status = 'timeout'
        report.result = 'failed: time budget exceeded'
        continue
      }
      outcome = raced
    } catch (err) {
      // A code, not the message: a message can quote what was being written.
      const code = failureCode(err)
      outcome = { status: 'failed', result: `failed: ${code}` }
      await log(db, 'automation.job_failed', { type: 'automation' }, { code: job.code, error: code }, 'automation')
    }
    const finishedAt = new Date(now.getTime() + (Date.now() - t0))
    const next = nextDue({ ...job, last_run_at: finishedAt.toISOString(), last_status: outcome.status }, finishedAt)
    const duration = Date.now() - t0
    const { error: finishError } = await db.rpc('mkt_finish_job', { p_code: job.code, p_status: outcome.status, p_result: outcome.result, p_duration_ms: duration, p_next_due: next, p_ran_at: finishedAt.toISOString() })
    if (finishError) console.error('[marketing] job finish not recorded', job.code, finishError.code)
    Object.assign(report, { status: outcome.status, result: outcome.result, next_due_at: next, duration_ms: duration })
  }

  const ran = reports.filter((r) => r.status === 'ok' || r.status === 'failed' || r.status === 'timeout')
  if (!dryRun && ran.length) {
    await log(db, 'automation.ran', {}, { jobs: Object.fromEntries(ran.map((r) => [r.code, r.status])), failed: ran.filter((r) => r.status !== 'ok').map((r) => r.code) }, 'automation')
  }
  return reports
}
