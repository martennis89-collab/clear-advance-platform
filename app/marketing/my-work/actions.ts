'use server'

import { run } from '@/lib/marketing/actions'
import { MarketingError, getSettings, log } from '@/lib/marketing/service'
import { DAY_NAMES, addDays, isoWeek, rhythmDayIndex, sofiaToday, weekStart } from '../tasks/shared'

/**
 * Turn this week's operating rhythm into tasks for the person who asked.
 *
 * The key `rhythm:<isoWeek>:<day>` is the same one the weekly automation uses,
 * so pressing the button twice, or pressing it in a week the automation
 * already ran, creates nothing new. A second entry on the same day gets a
 * numbered key so that it is not swallowed by the first.
 */
export async function createRhythmTasks() {
  await run('/marketing/my-work#rhythm', 'write', async ({ db, session }) => {
    const settings = await getSettings(db)
    const rhythm = settings?.weekly_rhythm ?? []
    if (!rhythm.length) throw new MarketingError('No weekly rhythm is set. Add one in Settings first.')
    const today = sofiaToday()
    const monday = weekStart(today)
    const week = isoWeek(today)
    const seen = new Map<number, number>()
    let created = 0
    let undated = 0
    for (const entry of rhythm) {
      const index = rhythmDayIndex(entry.day)
      if (index === null) {
        undated++
        continue
      }
      const nth = seen.get(index) ?? 0
      seen.set(index, nth + 1)
      const day = DAY_NAMES[index].toLowerCase()
      const { error } = await db.from('mkt_tasks').insert({
        title: String(entry.title ?? '').slice(0, 200) || `${DAY_NAMES[index]} rhythm`, body: String(entry.body ?? ''), category: 'rhythm', due_date: addDays(monday, index),
        assignee_id: session.id, dedupe_key: `rhythm:${week}:${day}${nth ? `:${nth + 1}` : ''}`,
      })
      if (error && error.code !== '23505') throw new Error(`rhythm task: ${error.message}`)
      if (!error) created++
    }
    if (created) await log(db, 'rhythm.tasks_created', {}, { week, created })
    const skipped = undated ? ` ${undated} rhythm entr${undated === 1 ? 'y has' : 'ies have'} no recognisable day and ${undated === 1 ? 'was' : 'were'} skipped.` : ''
    return { ok: created ? `${created} rhythm task${created === 1 ? '' : 's'} created for ${week} and assigned to you.${skipped}` : `This week's rhythm tasks already exist.${skipped}` }
  })
}
