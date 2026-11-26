import { computeOpportunities, refreshOpportunities } from './opportunities'
import { list, log, must, type Db } from './service'
import type { Asset, Campaign, Client, ClientTreatment, Experiment, Playbook, Settings, Staff, Task, Treatment } from './types'

/**
 * The fixed rules behind mkt_automations. Each row of that table is a switch;
 * each rule is a function here. Deliberately not a builder: there is no
 * condition language, no template and no per-client configuration, and adding
 * a rule means writing one and having it reviewed.
 *
 * What a rule may do: create a task, write a notification for a member of
 * staff, move an experiment to "in review", recompute the opportunity list.
 * What no rule can do: spend, publish, pause, e-mail, message a patient or
 * call an external service. There is no code path from here to any of those.
 *
 * Safe to run twice. Every task carries a dedupe key the database enforces
 * (mkt_tasks.dedupe_key is unique), so the same event never makes the same
 * task again however often the worker is called, and a task someone has
 * already completed is not resurrected.
 *
 * Each rule runs in its own try/catch: one failing does not stop the rest,
 * and the report says which it was.
 *
 * The worker runs each rule as a scheduled job through lib/marketing/jobs.ts
 * (its schedule is on its mkt_automations row); runAutomations below runs
 * them all at once, unscheduled, and is kept for tests and manual use.
 */

export interface RuleReport { code: string; enabled: boolean; ok: boolean; planned: number; applied: number; error: string | null }
export interface Outcome { planned: number; applied: number }
export interface Context { db: Db; today: string; dryRun: boolean }

type NewTask = Pick<Task, 'title' | 'category'> & Partial<Pick<Task, 'client_id' | 'body' | 'kind' | 'priority' | 'due_date' | 'assignee_id' | 'entity_type' | 'entity_id'>> & { dedupe_key: string }

const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** True when the task was created now; false when it already existed. */
async function createTask(db: Db, task: NewTask): Promise<boolean> {
  const { error } = await db.from('mkt_tasks').insert(task)
  if (!error) return true
  if (error.code === '23505') return false
  throw new Error(`task: ${error.message}`)
}

/** Which of these dedupe keys already have a task. Used by a dry run, which must count without writing. */
async function existingKeys(db: Db, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set()
  return new Set((await list<{ dedupe_key: string }>(db.from('mkt_tasks').select('dedupe_key').in('dedupe_key', keys), 'tasks')).map((t) => t.dedupe_key))
}

async function createTasks({ db, dryRun }: Context, tasks: NewTask[], after?: (task: NewTask, created: boolean) => Promise<void>): Promise<Outcome> {
  const had = await existingKeys(db, tasks.map((t) => t.dedupe_key))
  const fresh = tasks.filter((t) => !had.has(t.dedupe_key))
  if (dryRun) return { planned: fresh.length, applied: 0 }
  let applied = 0
  for (const task of tasks) {
    const created = had.has(task.dedupe_key) ? false : await createTask(db, task)
    if (created) applied++
    if (after) await after(task, created)
  }
  return { planned: fresh.length, applied }
}

// -------------------------------------------------------------------- rules
async function experimentReviewDue(ctx: Context): Promise<Outcome> {
  const due = await list<Experiment>(ctx.db.from('mkt_experiments').select('*').eq('status', 'running').lte('review_date', ctx.today), 'experiments')
  return createTasks(ctx, due.map((e) => ({
    client_id: e.client_id, title: `Evaluate experiment: ${e.title.slice(0, 160)}`, body: 'The review date has been reached. Record what happened, the evidence status and the next action.',
    kind: 'review', category: 'experiment', priority: 'high', due_date: ctx.today, assignee_id: e.owner_id, entity_type: 'experiment', entity_id: e.id,
    dedupe_key: `exp-review:${e.id}:${e.review_date}`,
  })), async (task) => {
    // Whether or not the task is new: an experiment past its review date is in review.
    await must(ctx.db.from('mkt_experiments').update({ status: 'in_review' }).eq('id', task.entity_id!).eq('status', 'running').select(), 'experiment')
  })
}

async function assetAwaitingReview(ctx: Context): Promise<Outcome> {
  const waiting = await list<Asset>(ctx.db.from('mkt_assets').select('*').eq('status', 'in_review'), 'assets')
  if (!waiting.length) return { planned: 0, applied: 0 }
  const open = await list<Task>(ctx.db.from('mkt_tasks').select('*').eq('entity_type', 'asset').in('entity_id', waiting.map((a) => a.id)).in('status', ['todo', 'doing', 'in_review']), 'tasks')
  const covered = new Set(open.map((t) => t.entity_id))
  return createTasks(ctx, waiting.filter((a) => !covered.has(a.id)).map((a) => ({
    client_id: a.client_id, title: `Review creative: ${(a.code ?? a.title).slice(0, 160)}`, body: 'Check the brief, the claims, usage rights and, for a patient image, the consent reference.',
    kind: 'approval', category: 'review', entity_type: 'asset', entity_id: a.id,
    // One per version: a creative sent back and resubmitted as the same version does not ask twice.
    dedupe_key: `asset-review:${a.id}:v${a.version}`,
  })))
}

// "Published" is the campaign workflow's running state (migration 0039 renamed "live"); whether its ads deliver is a separate fact.
async function campaignReviewDue(ctx: Context): Promise<Outcome> {
  const due = await list<Campaign>(ctx.db.from('mkt_campaigns').select('*').eq('status', 'published').lte('review_date', ctx.today), 'campaigns')
  return createTasks(ctx, due.map((c) => ({
    client_id: c.client_id, title: `Review campaign: ${c.name.slice(0, 160)}`, body: 'Review delivery and the CRM outcomes for its enquiries, then set the next review date.',
    kind: 'review', category: 'review', due_date: ctx.today, assignee_id: c.owner_id, entity_type: 'campaign', entity_id: c.id,
    dedupe_key: `campaign-review:${c.id}:${c.review_date}`,
  })))
}

async function playbookUpdateAvailable(ctx: Context): Promise<Outcome> {
  const [cts, playbooks, clients, treatments] = await Promise.all([
    list<ClientTreatment>(ctx.db.from('mkt_client_treatments').select('*'), 'client treatments'),
    list<Playbook>(ctx.db.from('mkt_playbooks').select('*'), 'playbooks'),
    list<Client>(ctx.db.from('mkt_clients').select('*'), 'clients'),
    list<Treatment>(ctx.db.from('mkt_treatments').select('*'), 'treatments'),
  ])
  const tasks: NewTask[] = []
  const owner = new Map<string, { userId: string; href: string; title: string }>()
  for (const ct of cts.filter((x) => x.status !== 'archived')) {
    const playbook = playbooks.find((p) => p.id === ct.playbook_id)
    const client = clients.find((c) => c.id === ct.client_id)
    if (!playbook || !client || client.status === 'archived' || playbook.published_version <= ct.playbook_version) continue
    const name = treatments.find((t) => t.id === ct.treatment_id)?.name ?? 'Treatment'
    const key = `playbook-update:${ct.id}:${playbook.published_version}`
    const title = `${client.name}: review ${name} playbook v${playbook.published_version} (client is on v${ct.playbook_version})`
    tasks.push({
      client_id: client.id, title: title.slice(0, 200), body: 'See what changed and accept it for this client. Existing briefs and experiments keep the version they were written against.',
      category: 'playbook', assignee_id: client.owner_id, entity_type: 'client_treatment', entity_id: ct.id, dedupe_key: key,
    })
    if (client.owner_id) owner.set(key, { userId: client.owner_id, href: `/marketing/clients/${client.code}?tab=treatments`, title: title.slice(0, 200) })
  }
  return createTasks(ctx, tasks, async (task, created) => {
    const to = owner.get(task.dedupe_key)
    // Told once, when the task is made; never again for the same version.
    if (created && to) await must(ctx.db.from('mkt_notifications').insert({ user_id: to.userId, title: to.title, href: to.href, kind: 'playbook' }), 'notification')
  })
}

async function reportPeriodEnded(ctx: Context): Promise<Outcome> {
  if (Number(ctx.today.slice(8, 10)) > 3) return { planned: 0, applied: 0 }
  const lastDay = addDays(`${ctx.today.slice(0, 7)}-01`, -1)
  const month = lastDay.slice(0, 7)
  const label = new Date(`${lastDay}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const clients = await list<Client>(ctx.db.from('mkt_clients').select('*').eq('status', 'active'), 'clients')
  // A reminder to a person. The report itself is drafted, reviewed and approved by people, and nothing here sends one.
  return createTasks(ctx, clients.map((c) => ({
    client_id: c.id, title: `Draft the monthly report for ${label}: ${c.name}`.slice(0, 200), body: `Period ${month}-01 to ${lastDay}. Later funnel stages for the month are still being recorded; say so in the report.`,
    category: 'reporting', due_date: addDays(ctx.today, 5), assignee_id: c.owner_id, entity_type: 'client', entity_id: c.id,
    dedupe_key: `report:${c.id}:${month}`,
  })))
}

async function syncFailed(ctx: Context): Promise<Outcome> {
  // Two days back from the end of today rather than 24 hours from now, so a run that failed just before midnight is not missed. Told once either way.
  const since = new Date(Date.parse(`${ctx.today}T23:59:59Z`) - 2 * 86_400_000).toISOString()
  const failed = (await list<{ id: string; provider: string; mode: string; client_id: string | null }>(ctx.db.from('mkt_sync_runs').select('*').eq('status', 'failed').gte('started_at', since), 'sync runs')).filter((r) => r.mode === 'live')
  if (!failed.length) return { planned: 0, applied: 0 }
  // The activity log is the record of having told people, because a notification is readable only by the person it is for.
  const told = new Set((await list<{ entity_id: string | null }>(ctx.db.from('mkt_activity').select('entity_id').eq('action', 'automation.sync_failure_notified').in('entity_id', failed.map((r) => r.id)), 'activity')).map((a) => a.entity_id))
  const fresh = failed.filter((r) => !told.has(r.id))
  if (ctx.dryRun || !fresh.length) return { planned: fresh.length, applied: 0 }
  const admins = (await list<Staff>(ctx.db.from('mkt_staff').select('*').eq('active', true).in('role', ['owner', 'director']), 'staff')).map((s) => s.user_id)
  let applied = 0
  for (const run of fresh) {
    if (admins.length) {
      await must(ctx.db.from('mkt_notifications').insert(admins.map((user_id) => ({ user_id, title: `A ${run.provider.replaceAll('_', ' ')} run failed`, href: '/marketing/integrations', kind: 'integration' }))), 'notifications')
    }
    await log(ctx.db, 'automation.sync_failure_notified', { type: 'sync_run', id: run.id, clientId: run.client_id }, { provider: run.provider, notified: admins.length }, 'automation')
    applied++
  }
  return { planned: fresh.length, applied }
}

const DAY_NAMES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

/** ISO 8601 week ("2026-W48"), computed exactly as app/marketing/tasks/shared.ts does: the two must agree on the key. */
export function isoWeek(day: string): string {
  const monday = addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7))
  const thursday = new Date(`${addDays(monday, 3)}T00:00:00Z`)
  const jan1 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1))
  const week = Math.floor((thursday.getTime() - jan1.getTime()) / 86_400_000 / 7) + 1
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** "Monday", "mon" or 1-7; anything else has no day. The same reading as the My work page's. */
function rhythmDayIndex(day: unknown): number | null {
  const s = String(day ?? '').trim().toLowerCase()
  const byName = DAY_NAMES.findIndex((d) => d.slice(0, 3) === s.slice(0, 3))
  if (s.length >= 3 && byName >= 0) return byName
  const n = Number(s)
  return Number.isInteger(n) && n >= 1 && n <= 7 ? n - 1 : null
}

async function weeklyRhythm(ctx: Context): Promise<Outcome> {
  // Monday is day 1 in UTC; the worker's "today" is a UTC day.
  if (new Date(`${ctx.today}T12:00:00Z`).getUTCDay() !== 1) return { planned: 0, applied: 0 }
  const settings = (await must(ctx.db.from('mkt_settings').select('*').eq('id', true).maybeSingle(), 'settings')) as unknown as Settings | null
  const rhythm = Array.isArray(settings?.weekly_rhythm) ? settings.weekly_rhythm : []
  const week = isoWeek(ctx.today)
  const seen = new Map<number, number>()
  const tasks: NewTask[] = []
  for (const entry of rhythm) {
    const index = rhythmDayIndex(entry?.day)
    // An entry with no recognisable day is skipped, as the "create this week's tasks" button skips it.
    if (index === null) continue
    const nth = seen.get(index) ?? 0
    seen.set(index, nth + 1)
    const name = DAY_NAMES[index]
    tasks.push({
      title: String(entry.title ?? '').slice(0, 200) || `${name.charAt(0).toUpperCase()}${name.slice(1)} rhythm`, body: String(entry.body ?? ''), category: 'rhythm', due_date: addDays(ctx.today, index),
      // The key the My work button uses too, so the week's tasks exist once whichever made them. Unassigned here: who picks them up is decided on the day.
      dedupe_key: `rhythm:${week}:${name}${nth ? `:${nth + 1}` : ''}`,
    })
  }
  return createTasks(ctx, tasks)
}

async function refreshOpportunitiesRule(ctx: Context): Promise<Outcome> {
  const now = `${ctx.today}T12:00:00.000Z`
  if (ctx.dryRun) return { planned: (await computeOpportunities(ctx.db, now)).length, applied: 0 }
  const result = await refreshOpportunities(ctx.db, now, 'automation')
  return { planned: result.open, applied: result.added + result.resolved }
}

export const RULES: Record<string, (ctx: Context) => Promise<Outcome>> = {
  experiment_review_due: experimentReviewDue,
  asset_awaiting_review: assetAwaitingReview,
  campaign_review_due: campaignReviewDue,
  playbook_update_available: playbookUpdateAvailable,
  report_period_ended: reportPeriodEnded,
  sync_failed: syncFailed,
  weekly_rhythm: weeklyRhythm,
  refresh_opportunities: refreshOpportunitiesRule,
}

/**
 * Run every enabled rule once. `today` is a UTC day, 'YYYY-MM-DD'. A dry run
 * counts what each rule would do and writes nothing at all, not even
 * "last run".
 */
export async function runAutomations(db: Db, today: string = new Date().toISOString().slice(0, 10), options: { dryRun?: boolean } = {}): Promise<RuleReport[]> {
  const dryRun = Boolean(options.dryRun)
  const switches = await list<{ code: string; enabled: boolean }>(db.from('mkt_automations').select('*'), 'automations')
  const reports: RuleReport[] = []
  for (const [code, rule] of Object.entries(RULES)) {
    // A rule with no switch row is off: the migration is what creates the switches.
    const enabled = switches.find((s) => s.code === code)?.enabled === true
    const report: RuleReport = { code, enabled, ok: true, planned: 0, applied: 0, error: null }
    if (enabled) {
      try {
        Object.assign(report, await rule({ db, today, dryRun }))
      } catch (err) {
        report.ok = false
        // The message may name a table or column. It never holds a patient: none is in these tables.
        report.error = (err instanceof Error ? err.message : 'failed').slice(0, 200)
      }
      if (!dryRun) {
        const result = report.ok ? `ok: ${report.applied} applied of ${report.planned} due` : `failed: ${report.error}`
        const { error } = await db.from('mkt_automations').update({ last_run_at: new Date().toISOString(), last_result: result }).eq('code', code)
        if (error) console.error('[marketing] automation result not recorded', code, error.code)
      }
    }
    reports.push(report)
  }
  if (!dryRun) {
    await log(db, 'automation.ran', {}, {
      rules: Object.fromEntries(reports.filter((r) => r.enabled).map((r) => [r.code, r.ok ? r.applied : 'failed'])),
      failed: reports.filter((r) => !r.ok).map((r) => r.code),
    }, 'automation')
  }
  return reports
}
