import type { AppointmentStatus, LeadStatus } from '@/lib/types'

/**
 * The pipeline, in one place.
 *
 * These stages are not administrative bookkeeping - they are the conversion
 * events. `lead_created` is what every advertiser already sends, and it is why
 * ad platforms happily buy cheap junk leads. `booked`, `attended` and `won` are
 * the signals that make Meta and Google optimise towards patients instead. The
 * order below is the order the money moves in.
 */
export const PIPELINE: readonly LeadStatus[] = [
  'new',
  'contacted',
  'qualified',
  'booked',
  'attended',
  'won',
] as const

/** Not a stage - an exit. Kept out of PIPELINE so funnel counts stay honest. */
export const LOST: LeadStatus = 'lost'

export const ALL_STATUSES: readonly LeadStatus[] = [...PIPELINE, LOST]

/** Client-facing UI is Bulgarian; the clinic reads these, not us. */
export const STATUS_BG: Record<LeadStatus, string> = {
  new: 'Нов',
  contacted: 'Осъществен контакт',
  qualified: 'Квалифициран',
  booked: 'Записан час',
  attended: 'Явил се',
  won: 'Спечелен',
  lost: 'Загубен',
}

/** The Clear Advance console stays English. */
export const STATUS_EN: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  qualified: 'Qualified',
  booked: 'Booked',
  attended: 'Attended',
  won: 'Won',
  lost: 'Lost',
}

export const APPOINTMENT_STATUS_BG: Record<AppointmentStatus, string> = {
  scheduled: 'Насрочен',
  attended: 'Явил се',
  no_show: 'Не се яви',
  cancelled: 'Отказан',
}

export function isLeadStatus(value: unknown): value is LeadStatus {
  return typeof value === 'string' && (ALL_STATUSES as string[]).includes(value)
}

export function isAppointmentStatus(value: unknown): value is AppointmentStatus {
  return (
    typeof value === 'string' &&
    ['scheduled', 'attended', 'no_show', 'cancelled'].includes(value)
  )
}

/**
 * The stage a lead should usually move to next.
 *
 * Only a suggestion for the primary button. Any transition is permitted - a
 * receptionist correcting a mistake must not be blocked by our funnel diagram,
 * and the history table records what actually happened either way.
 */
export function nextStage(status: LeadStatus): LeadStatus | null {
  const index = PIPELINE.indexOf(status)
  if (index === -1 || index === PIPELINE.length - 1) return null
  return PIPELINE[index + 1]
}

/** Tailwind classes per stage, so a pipeline reads at a glance. */
export const STATUS_TONE: Record<LeadStatus, string> = {
  new: 'bg-blue-50 text-blue-900 border-blue-200',
  contacted: 'bg-slate-50 text-slate-900 border-slate-200',
  qualified: 'bg-amber-50 text-amber-900 border-amber-200',
  booked: 'bg-violet-50 text-violet-900 border-violet-200',
  attended: 'bg-teal-50 text-teal-900 border-teal-200',
  won: 'bg-emerald-50 text-emerald-900 border-emerald-200',
  lost: 'bg-neutral-100 text-neutral-600 border-neutral-300',
}
