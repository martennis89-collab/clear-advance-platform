import { hrefFor } from '@/lib/marketing/links'
import { list, type Db } from '@/lib/marketing/service'
import type { Campaign, Experiment, Report, Task } from '@/lib/marketing/types'

/**
 * One calendar out of the dates that already exist on other records. Nothing
 * is copied into a calendar table: an event here IS a task's due date, a
 * campaign's launch or review date, an experiment's start or review date, or
 * the last day of a report's period, so the calendar cannot disagree with them.
 *
 * A repeating task appears once, at its next occurrence. Later occurrences do
 * not exist until the one before is completed, and are not drawn as if they did.
 */

export type Movable = 'task' | 'experiment_review' | 'campaign_review'

export interface CalendarEvent {
  /** Stable per record and date field; also the iCalendar UID stem. */
  key: string
  day: string
  label: string
  title: string
  href: string
  clientId: string | null
  ownerId: string | null
  /** Set when the date can be changed from the calendar. */
  move: Movable | null
  id: string
  done: boolean
  repeats: string | null
}

const TASK_LABELS: Record<string, string> = {
  production: 'Production', launch: 'Launch', research: 'Research', reporting: 'Reporting', meeting: 'Meeting', offer: 'Offer review', playbook: 'Playbook review',
  integration: 'Integration', onboarding: 'Onboarding', review: 'Review', experiment: 'Experiment task', rhythm: 'Weekly rhythm', general: 'Task',
}

export interface EventFilter { from: string; to: string; clientId?: string | null; ownerId?: string | null }

export async function gatherEvents(db: Db, { from, to, clientId, ownerId }: EventFilter): Promise<CalendarEvent[]> {
  let tasks = db.from('mkt_tasks').select('id, title, kind, category, status, due_date, client_id, assignee_id, recurrence').neq('status', 'cancelled').gte('due_date', from).lte('due_date', to)
  let launches = db.from('mkt_campaigns').select('id, name, launch_date, client_id, owner_id, status').neq('status', 'archived').gte('launch_date', from).lte('launch_date', to)
  let campaignReviews = db.from('mkt_campaigns').select('id, name, review_date, client_id, owner_id, status').neq('status', 'archived').gte('review_date', from).lte('review_date', to)
  let starts = db.from('mkt_experiments').select('id, title, start_date, client_id, owner_id, status').neq('status', 'cancelled').gte('start_date', from).lte('start_date', to)
  let reviews = db.from('mkt_experiments').select('id, title, review_date, client_id, owner_id, status').neq('status', 'cancelled').gte('review_date', from).lte('review_date', to)
  let reports = db.from('mkt_reports').select('id, title, period_to, client_id, status').neq('status', 'archived').gte('period_to', from).lte('period_to', to)
  if (clientId) {
    tasks = tasks.eq('client_id', clientId)
    launches = launches.eq('client_id', clientId)
    campaignReviews = campaignReviews.eq('client_id', clientId)
    starts = starts.eq('client_id', clientId)
    reviews = reviews.eq('client_id', clientId)
    reports = reports.eq('client_id', clientId)
  }
  if (ownerId) {
    tasks = tasks.eq('assignee_id', ownerId)
    launches = launches.eq('owner_id', ownerId)
    campaignReviews = campaignReviews.eq('owner_id', ownerId)
    starts = starts.eq('owner_id', ownerId)
    reviews = reviews.eq('owner_id', ownerId)
  }

  type T = Pick<Task, 'id' | 'title' | 'kind' | 'category' | 'status' | 'due_date' | 'client_id' | 'assignee_id' | 'recurrence'>
  type C = Pick<Campaign, 'id' | 'name' | 'launch_date' | 'review_date' | 'client_id' | 'owner_id' | 'status'>
  type E = Pick<Experiment, 'id' | 'title' | 'start_date' | 'review_date' | 'client_id' | 'owner_id' | 'status'>
  type R = Pick<Report, 'id' | 'title' | 'period_to' | 'client_id' | 'status'>
  const [t, l, cr, s, r, rp] = await Promise.all([
    list<T>(tasks.limit(2000), 'tasks'),
    list<C>(launches, 'campaign launches'),
    list<C>(campaignReviews, 'campaign reviews'),
    list<E>(starts, 'experiment starts'),
    list<E>(reviews, 'experiment reviews'),
    // A report has no owner, so it belongs to nobody's personal calendar.
    ownerId ? Promise.resolve([] as R[]) : list<R>(reports, 'reports'),
  ])

  const events: CalendarEvent[] = [
    ...t.map((x): CalendarEvent => ({
      key: `task-${x.id}`, id: x.id, day: x.due_date!, label: x.kind === 'event' ? (x.category === 'meeting' ? 'Meeting' : 'Event') : TASK_LABELS[x.category] ?? 'Task',
      title: x.title, href: hrefFor('task', x.id), clientId: x.client_id, ownerId: x.assignee_id, move: 'task', done: x.status === 'done', repeats: x.recurrence,
    })),
    ...l.map((x): CalendarEvent => ({
      key: `campaign-launch-${x.id}`, id: x.id, day: x.launch_date!, label: 'Campaign launch', title: x.name, href: hrefFor('campaign', x.id), clientId: x.client_id, ownerId: x.owner_id,
      move: null, done: false, repeats: null,
    })),
    ...cr.map((x): CalendarEvent => ({
      key: `campaign-review-${x.id}`, id: x.id, day: x.review_date!, label: 'Campaign review', title: x.name, href: hrefFor('campaign', x.id), clientId: x.client_id, ownerId: x.owner_id,
      move: 'campaign_review', done: x.status === 'archived', repeats: null,
    })),
    ...s.map((x): CalendarEvent => ({
      key: `experiment-start-${x.id}`, id: x.id, day: x.start_date!, label: 'Experiment start', title: x.title, href: hrefFor('experiment', x.id), clientId: x.client_id, ownerId: x.owner_id,
      move: null, done: false, repeats: null,
    })),
    ...r.map((x): CalendarEvent => ({
      key: `experiment-review-${x.id}`, id: x.id, day: x.review_date!, label: 'Experiment review', title: x.title, href: hrefFor('experiment', x.id), clientId: x.client_id, ownerId: x.owner_id,
      move: x.status === 'completed' ? null : 'experiment_review', done: x.status === 'completed', repeats: null,
    })),
    ...rp.map((x): CalendarEvent => ({
      key: `report-${x.id}`, id: x.id, day: x.period_to, label: 'Report period ends', title: x.title, href: hrefFor('report', x.id), clientId: x.client_id, ownerId: null,
      move: null, done: false, repeats: null,
    })),
  ]
  return events.sort((a, b) => a.day.localeCompare(b.day) || a.label.localeCompare(b.label) || a.title.localeCompare(b.title))
}
