'use server'

import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { requireOrgOperator } from '@/lib/auth'
import { isFutureInstant, zonedLocalToUtcIso } from '@/lib/datetime'
import { dispatchTrackingEvent } from '@/lib/delivery/dispatch'
import { parseAmountToMinor } from '@/lib/money'
import { isAppointmentStatus, isLeadStatus } from '@/lib/pipeline'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { createSupabaseServerClient } from '@/lib/supabase/server'

/**
 * Pipeline mutations.
 *
 * Each one re-runs requireOrgOperator, so a viewer or forged form post cannot
 * change another tenant's rows. Even if this guard were wrong, every query below
 * runs as the signed-in user and RLS would return nothing. The status history is
 * written by a database trigger, never here: a transition that happened must be
 * recorded, whichever code path caused it.
 */

function refresh(orgSlug: string, leadId?: string) {
  revalidatePath(`/o/${orgSlug}`)
  revalidatePath(`/o/${orgSlug}/leads`)
  if (leadId) revalidatePath(`/o/${orgSlug}/leads/${leadId}`)
}

export async function updateLeadStatus(formData: FormData) {
  const orgSlug = String(formData.get('org') ?? '')
  const leadId = String(formData.get('lead_id') ?? '')
  const status = formData.get('status')

  if (!isLeadStatus(status)) throw new Error('invalid_status')

  const { organization } = await requireOrgOperator(orgSlug)
  const supabase = await createSupabaseServerClient()

  const { error } = await supabase
    .from('leads')
    .update({ status })
    .eq('id', leadId)
    .eq('organization_id', organization.id)

  if (error) throw new Error('status_update_failed')
  refresh(orgSlug, leadId)
}

export async function createAppointment(formData: FormData) {
  const orgSlug = String(formData.get('org') ?? '')
  const leadId = String(formData.get('lead_id') ?? '')
  const local = String(formData.get('scheduled_at') ?? '')
  const note = String(formData.get('note') ?? '').trim() || null

  const { organization } = await requireOrgOperator(orgSlug)

  const scheduledAt = zonedLocalToUtcIso(local, organization.timezone)
  if (!scheduledAt) throw new Error('invalid_datetime')

  const supabase = await createSupabaseServerClient()

  const { error } = await supabase.from('appointments').insert({
    organization_id: organization.id,
    lead_id: leadId,
    scheduled_at: scheduledAt,
    note,
  })
  if (error) throw new Error('appointment_create_failed')

  // The database trigger advances the lead to Booked in this same transaction.

  refresh(orgSlug, leadId)
}

export async function updateAppointmentStatus(formData: FormData) {
  const orgSlug = String(formData.get('org') ?? '')
  const leadId = String(formData.get('lead_id') ?? '')
  const appointmentId = String(formData.get('appointment_id') ?? '')
  const status = formData.get('status')

  if (!isAppointmentStatus(status)) throw new Error('invalid_status')

  const { organization } = await requireOrgOperator(orgSlug)
  const supabase = await createSupabaseServerClient()

  const { error } = await supabase
    .from('appointments')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', appointmentId)
    .eq('organization_id', organization.id)
  if (error) throw new Error('appointment_update_failed')

  // The database trigger advances the lead to Attended in this same transaction.

  refresh(orgSlug, leadId)
}

export async function recordSale(formData: FormData) {
  const orgSlug = String(formData.get('org') ?? '')
  const leadId = String(formData.get('lead_id') ?? '')
  const amountInput = String(formData.get('amount') ?? '')
  const occurredLocal = String(formData.get('occurred_at') ?? '').trim()
  const note = String(formData.get('note') ?? '').trim() || null

  const { organization } = await requireOrgOperator(orgSlug)

  // Reject rather than round: this number becomes the value we bid on.
  const amountMinor = parseAmountToMinor(amountInput)
  if (amountMinor === null) throw new Error('invalid_amount')

  // When the treatment was actually sold, not when it was typed in. Google's
  // offline conversion import wants the former.
  const now = new Date()
  const occurredAt = occurredLocal
    ? zonedLocalToUtcIso(occurredLocal, organization.timezone)
    : now.toISOString()
  if (!occurredAt) throw new Error('invalid_datetime')
  if (isFutureInstant(occurredAt, now.getTime())) throw new Error('future_sale_datetime')

  const supabase = await createSupabaseServerClient()

  const { data: sale, error } = await supabase
    .from('sales')
    .insert({
      organization_id: organization.id,
      lead_id: leadId,
      amount_minor: amountMinor,
      currency: organization.currency,
      occurred_at: occurredAt,
      note,
    })
    .select('id')
    .single()
  if (error) throw new Error('sale_create_failed')

  // The database trigger moves the lead to Won in this same transaction.
  // It also creates the immutable Purchase event and durable delivery row.
  // Dispatch just that event immediately; the queue remains the source of
  // truth and will retry it if Meta is temporarily unavailable.
  after(async () => {
    try {
      const admin = createSupabaseAdminClient()
      const { data: event, error: eventError } = await admin
        .from('tracking_events')
        .select('id')
        .eq('organization_id', organization.id)
        .eq('source_id', sale.id)
        .eq('event_name', 'sale')
        .maybeSingle()

      if (eventError) throw eventError
      if (event) await dispatchTrackingEvent(event.id, admin)
    } catch (err) {
      console.error(
        '[sales] immediate delivery failed',
        err instanceof Error ? err.message : err,
      )
    }
  })

  refresh(orgSlug, leadId)
}
