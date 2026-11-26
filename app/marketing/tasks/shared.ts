import type { SessionUser } from '@/lib/auth'
import { hrefFor } from '@/lib/marketing/links'
import { peopleNames } from '@/lib/marketing/people'
import { list, log, must, type Db } from '@/lib/marketing/service'
import { ROLE_LABELS, type MktRole, type Task } from '@/lib/marketing/types'

/**
 * What the Command Centre, My work, Tasks and the Calendar all need: calendar
 * dates, the people a task can be given to, and the one place a task is
 * completed.
 *
 * Dates are calendar dates (YYYY-MM-DD) throughout. "Today" is today in Sofia,
 * where the agency works: a task due on the 25th is due on the 25th there, not
 * in UTC. Arithmetic is done at UTC midnight so that no daylight-saving change
 * can move a date.
 */

export const TZ = 'Europe/Sofia'

export function sofiaToday(now: Date = new Date()): string {
  // en-CA formats a date as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

export const isDay = (s: string | undefined | null): s is string => Boolean(s) && /^\d{4}-\d{2}-\d{2}$/.test(s!) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))

const at = (day: string) => new Date(`${day}T00:00:00Z`)
const iso = (d: Date) => d.toISOString().slice(0, 10)

export function addDays(day: string, n: number): string {
  const d = at(day)
  d.setUTCDate(d.getUTCDate() + n)
  return iso(d)
}

/** 0 = Monday ... 6 = Sunday. */
export const weekdayIndex = (day: string): number => (at(day).getUTCDay() + 6) % 7
export const weekStart = (day: string): string => addDays(day, -weekdayIndex(day))
export const monthStart = (day: string): string => `${day.slice(0, 7)}-01`

/** The same day of another month, clamped to that month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(day: string, n: number): string {
  const d = at(day)
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(d.getUTCDate(), last))
  return iso(target)
}

/** ISO 8601 week, e.g. "2026-W48": the week belongs to the year its Thursday is in. */
export function isoWeek(day: string): string {
  const thursday = at(addDays(weekStart(day), 3))
  const jan1 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1))
  const week = Math.floor((thursday.getTime() - jan1.getTime()) / 86_400_000 / 7) + 1
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const

/** The rhythm in Settings names its days in words ("Monday", "mon") or as 1-7; anything else has no day. */
export function rhythmDayIndex(day: string): number | null {
  const s = String(day ?? '').trim().toLowerCase()
  const byName = DAY_NAMES.findIndex((d) => d.toLowerCase().slice(0, 3) === s.slice(0, 3))
  if (s.length >= 3 && byName >= 0) return byName
  const n = Number(s)
  return Number.isInteger(n) && n >= 1 && n <= 7 ? n - 1 : null
}

export const fmtDay = (day: string, withWeekday = true): string =>
  at(day).toLocaleDateString('en-GB', { weekday: withWeekday ? 'short' : undefined, day: 'numeric', month: 'short', timeZone: 'UTC' })

export const fmtLongDay = (day: string): string =>
  at(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

export function nextOccurrence(day: string, recurrence: NonNullable<Task['recurrence']>): string {
  return recurrence === 'daily' ? addDays(day, 1) : recurrence === 'weekly' ? addDays(day, 7) : addMonths(day, 1)
}

// ------------------------------------------------------------- vocabulary
export const TASK_CATEGORIES = ['general', 'onboarding', 'production', 'review', 'launch', 'experiment', 'research', 'reporting', 'meeting', 'offer', 'playbook', 'integration', 'rhythm'] as const
export const TASK_STATUSES = ['todo', 'doing', 'in_review', 'done', 'cancelled'] as const
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export const TASK_KINDS = ['task', 'approval', 'review', 'event'] as const
export const RECURRENCES = ['daily', 'weekly', 'monthly'] as const
export const OPEN_STATUSES: Task['status'][] = ['todo', 'doing', 'in_review']

export const STATUS_LABELS: Record<Task['status'], string> = { todo: 'To do', doing: 'Doing', in_review: 'In review', done: 'Done', cancelled: 'Cancelled' }
export const title = (s: string): string => {
  const label = s.replaceAll('_', ' ')
  return label.charAt(0).toUpperCase() + label.slice(1)
}
export const oneOf = <T extends string>(allowed: readonly T[], value: string | undefined | null): T | null =>
  (allowed as readonly string[]).includes(value ?? '') ? (value as T) : null

const PRIORITY_RANK: Record<Task['priority'], number> = { urgent: 0, high: 1, normal: 2, low: 3 }
/** Most pressing first: by priority, then by due date with undated last. */
export const byUrgency = (a: Task, b: Task): number =>
  PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999')
export const byDue = (a: Task, b: Task): number =>
  (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]

// ------------------------------------------------------------------ people
export interface Person { id: string; label: string; role: MktRole | null; handles: string[] }

/**
 * Who a task can be given to: active marketing staff, and platform admins.
 *
 * A name is shown only where this person may read it: `profiles` answers for
 * oneself and, to a platform admin, for everyone. A marketing director who is
 * not a platform admin therefore sees colleagues by role, which is all the
 * database lets them know, and can still assign and mention them by role.
 */
export async function loadStaff(db: Db, session: SessionUser): Promise<Person[]> {
  const staff = await list<{ user_id: string; role: MktRole }>(db.from('mkt_staff').select('user_id, role').eq('active', true), 'staff')
  type Profile = { id: string; email: string | null; full_name: string | null; is_platform_admin: boolean }
  const profiles = new Map<string, Profile>()
  const ids = [...new Set([session.id, ...staff.map((s) => s.user_id)])]
  // Names without addresses, for staff who cannot read colleagues' profiles.
  const shared = await peopleNames(db)
  const [named, admins] = await Promise.all([
    db.from('profiles').select('id, email, full_name, is_platform_admin').in('id', ids),
    db.from('profiles').select('id, email, full_name, is_platform_admin').eq('is_platform_admin', true),
  ])
  // Unreadable rows are simply absent; that is the fallback, not an error.
  for (const p of [...((named.data ?? []) as Profile[]), ...((admins.data ?? []) as Profile[])]) profiles.set(p.id, p)

  const roleOf = new Map(staff.map((s) => [s.user_id, s.role]))
  const all = [...new Set([...ids, ...profiles.keys(), ...shared.keys()])]
  const people = all.map((id): Person => {
    const p = profiles.get(id)
    const role: MktRole | null = p?.is_platform_admin ? 'owner' : roleOf.get(id) ?? null
    const email = (id === session.id ? session.email ?? p?.email : p?.email)?.toLowerCase() ?? null
    const name = p?.full_name?.trim() || shared.get(id) || null
    const handles = new Set<string>()
    if (email) {
      handles.add(email)
      handles.add(email.split('@')[0])
    }
    if (name) {
      const parts = name.toLowerCase().split(/\s+/)
      handles.add(parts.join('-'))
      handles.add(parts.join('.'))
      handles.add(parts.join(''))
      handles.add(parts[0])
    }
    if (role) handles.add(role)
    const label = name || email || (role ? `${ROLE_LABELS[role]} (${id.slice(0, 4)})` : `Person ${id.slice(0, 4)}`)
    return { id, label: id === session.id ? `${label} (me)` : label, role, handles: [...handles] }
  })
  return people.sort((a, b) => (a.id === session.id ? -1 : b.id === session.id ? 1 : a.label.localeCompare(b.label)))
}

/** The people an "@name-or-email" in a comment refers to. A role ("@producer") reaches everyone who holds it. */
export function mentioned(body: string, staff: Person[], exceptId: string): Person[] {
  const handles = [...body.matchAll(/(?:^|[\s(])@([\p{L}\p{N}._+-]+(?:@[\p{L}\p{N}.-]+)?)/gu)].map((m) => m[1].toLowerCase().replace(/[.,;:!?]+$/, ''))
  if (!handles.length) return []
  return staff.filter((p) => p.id !== exceptId && p.handles.some((h) => handles.includes(h)))
}

export async function notify(db: Db, userIds: string[], text: string, href: string, kind: string): Promise<void> {
  if (!userIds.length) return
  const { error } = await db.from('mkt_notifications').insert(userIds.map((user_id) => ({ user_id, title: text.slice(0, 200), href, kind })))
  // Telling someone is secondary to the change itself, which has already been saved.
  if (error) console.error('[marketing] notification not sent', error.code)
}

// ----------------------------------------------------------- linked records
export interface ClientLite { id: string; code: string; name: string }

const SEGMENT_KIND: Record<string, string> = {
  studio: 'brief', library: 'asset', campaigns: 'campaign', testing: 'experiment', reports: 'report', research: 'research', intelligence: 'knowledge',
}
export const LINK_KINDS: Record<string, string> = {
  client: 'Client', brief: 'Brief', asset: 'Asset', campaign: 'Campaign', experiment: 'Experiment', report: 'Report', research: 'Research record',
  knowledge: 'Knowledge item', opportunity: 'Opportunity', task: 'Task',
}
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/**
 * A task is linked to a record by pasting that record's address from the
 * Marketing OS. The address already says what kind of record it is, so nobody
 * has to pick a type and copy an id.
 */
export function entityFromAddress(address: string, clients: ClientLite[]): { type: string; id: string } | null {
  const raw = address.trim()
  if (!raw) return null
  let path = raw
  try {
    if (raw.includes('://')) path = new URL(raw).pathname + new URL(raw).search
  } catch {
    return null
  }
  const parts = path.split(/[?#]/)[0].split('/').filter(Boolean)
  if (parts[0] !== 'marketing') return null
  if (parts[1] === 'clients' && parts[2]) {
    const client = clients.find((c) => c.code.toLowerCase() === parts[2].toLowerCase())
    return client ? { type: 'client', id: client.id } : null
  }
  if (parts[1] === 'tasks') {
    const id = path.match(UUID)?.[0]
    return id ? { type: 'task', id } : null
  }
  const kind = SEGMENT_KIND[parts[1] ?? '']
  const id = parts[2]?.match(UUID)?.[0]
  return kind && id ? { type: kind, id } : null
}

/** Where a task's linked record lives, or null when the link alone does not say (an angle needs its playbook). */
export function linkedHref(type: string | null, id: string | null, clients: ClientLite[], clientId?: string | null): string | null {
  if (!type) return null
  if (type === 'opportunity') return hrefFor('opportunity', id ?? '')
  if (!id) return null
  if (type === 'client') {
    const client = clients.find((c) => c.id === id)
    return client ? hrefFor('client', id, client.code) : null
  }
  if (type === 'offer') {
    const client = clients.find((c) => c.id === clientId)
    return client ? hrefFor('offer', id, client.code) : null
  }
  if (['brief', 'asset', 'campaign', 'experiment', 'report', 'research', 'knowledge', 'task', 'learning'].includes(type)) return hrefFor(type, id)
  const client = clients.find((c) => c.id === clientId)
  return client ? hrefFor('client', client.id, client.code) : null
}

// ---------------------------------------------------------------- templates
export const TASK_TEMPLATES: Record<string, { label: string; title: string; category: Task['category']; priority: Task['priority']; body: string }> = {
  onboarding_review: {
    label: 'Onboarding review', title: 'Onboarding review: ', category: 'onboarding', priority: 'high',
    body: 'Check before the client is marked active:\n- Clinic profile and brand profile are complete\n- Approved and prohibited claims are recorded\n- Verified facts (financing, pricing, clinician credentials) are ticked only where confirmed\n- Treatments are assigned and each pins a published playbook version\n- Commercial terms are confirmed\n- Existing campaigns and creatives are imported and reconciled',
  },
  creative_production: {
    label: 'Creative production', title: 'Produce creative: ', category: 'production', priority: 'normal',
    body: 'From the approved brief:\n- Produce the asset in the format the brief names\n- Record it in the Creative Library against the brief\n- Confirm usage rights; note patient consent if a patient appears\n- Run the compliance checklist\n- Send for review',
  },
  experiment_review: {
    label: 'Experiment review', title: 'Review experiment: ', category: 'experiment', priority: 'high',
    body: 'On the review date:\n- Check delivery reached the thresholds in Settings\n- Read the primary metric against the decision rule written before the start\n- Note confounders (budget changes, seasonality, follow-up capacity)\n- Record the evidence status and confidence\n- Write the learning and the next action',
  },
  monthly_report: {
    label: 'Monthly report', title: 'Monthly report: ', category: 'reporting', priority: 'normal',
    body: 'For the month just closed:\n- Import or sync delivery for the whole period\n- Generate the report and check the figures against the ad account\n- Write the commentary: what happened, what was learned, what is next\n- Send for approval before it goes to the client',
  },
  client_update: {
    label: 'Client update', title: 'Client update: ', category: 'meeting', priority: 'normal',
    body: 'Prepare:\n- What is running and what was launched since the last update\n- Enquiries and what became of them (counts from the CRM)\n- What is being tested and what was learned\n- What is needed from the clinic (approvals, facts to verify, media)',
  },
}

// ---------------------------------------------------------- status changes
/**
 * Move a task to a status, with the two rules that go with it: a task that is
 * blocked by an open task cannot be started, and completing a recurring task
 * creates the next occurrence exactly once. Returns a refusal for a person, or
 * null when it was done.
 */
export async function moveTask(db: Db, task: Task, status: Task['status'], today: string): Promise<string | null> {
  if (task.status === status) return null
  if (task.blocked_by && ['doing', 'in_review', 'done'].includes(status)) {
    const blocker = await must<Pick<Task, 'id' | 'title' | 'status'> | null>(db.from('mkt_tasks').select('id, title, status').eq('id', task.blocked_by).maybeSingle(), 'blocking task')
    if (blocker && OPEN_STATUSES.includes(blocker.status)) return `"${task.title}" is blocked by "${blocker.title}", which is still open.`
  }
  await must(db.from('mkt_tasks').update({ status, completed_at: status === 'done' ? new Date().toISOString() : null }).eq('id', task.id).select('id'), 'task')
  await log(db, `task.${status}`, { type: 'task', id: task.id, clientId: task.client_id }, { from: task.status })

  if (status === 'done' && task.recurrence) {
    const next = nextOccurrence(task.due_date ?? today, task.recurrence)
    // The key makes a second completion (after a reopen) a no-op rather than a duplicate.
    const { error } = await db.from('mkt_tasks').insert({
      client_id: task.client_id, title: task.title, body: task.body, kind: task.kind, category: task.category, priority: task.priority,
      due_date: next, assignee_id: task.assignee_id, entity_type: task.entity_type, entity_id: task.entity_id, recurrence: task.recurrence,
      dedupe_key: `recur:${task.id}:${next}`,
    })
    if (error && error.code !== '23505') throw new Error(`next occurrence: ${error.message}`)
  }
  return null
}

/** `?a=1&b=2` from whatever is set, for links that keep the current filters. */
export function query(params: Record<string, string | undefined | null>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v)
  const s = q.toString()
  return s ? `?${s}` : ''
}
