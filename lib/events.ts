import type { TrackingEventName } from '@/lib/types'

/**
 * The event stream, in the order the money moves.
 *
 * `lead_created` is the event every advertiser already sends, and the reason ad
 * platforms happily buy cheap enquiries. The four below it are the ones almost
 * nobody sends, and the ones that make Meta and Google optimise towards
 * patients. V0.6 delivers them; this module just names them.
 */
export const EVENT_SEQUENCE: readonly TrackingEventName[] = [
  'lead_created',
  'lead_qualified',
  'appointment_booked',
  'appointment_attended',
  'sale',
] as const

export const EVENT_LABEL_EN: Record<TrackingEventName, string> = {
  lead_created: 'Lead created',
  lead_qualified: 'Qualified',
  appointment_booked: 'Appointment booked',
  appointment_attended: 'Appointment attended',
  sale: 'Sale',
}
