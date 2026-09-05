'use server'

import { revalidatePath } from 'next/cache'
import { requireOrgMember } from '@/lib/auth'
import { zonedLocalToUtcIso } from '@/lib/datetime'
import { isAppointmentStatus, isLeadStatus } from '@/lib/pipeline'
import { createSupabaseServerClient } from '@/lib/supabase/server'

/**
 * Pipeline mutations.
 *
 * Each one re-runs requireOrgMember, so a forged form post cannot reach another
 * tenant's rows - and even if it did, every query below runs as the signed-in
 * user and RLS would return nothing. The status history is written by a database
 * trigger, never here: a transition that happened must be recorded, whichever
 * code path caused it.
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

  const { organization } = await requireOrgMember(orgSlug)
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

  const { organization } = await requireOrgMember(orgSlug)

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

  // Booking an appointment is what "booked" means. Only ever move forwards, so
  // a second appointment for a patient who already attended does not undo that.
  const { data: lead } = await supabase
    .from('leads')
    .select('status')
    .eq('id', leadId)
    .maybeSingle()

  if (lead && ['new', 'contacted', 'qualified'].includes(lead.status)) {
    await supabase
      .from('leads')
      .update({ status: 'booked' })
      .eq('id', leadId)
      .eq('organization_id', organization.id)
  }

  refresh(orgSlug, leadId)
}

export async function updateAppointmentStatus(formData: FormData) {
  const orgSlug = String(formData.get('org') ?? '')
  const leadId = String(formData.get('lead_id') ?? '')
  const appointmentId = String(formData.get('appointment_id') ?? '')
  const status = formData.get('status')

  if (!isAppointmentStatus(status)) throw new Error('invalid_status')

  const { organization } = await requireOrgMember(orgSlug)
  const supabase = await createSupabaseServerClient()

  const { error } = await supabase
    .from('appointments')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', appointmentId)
    .eq('organization_id', organization.id)
  if (error) throw new Error('appointment_update_failed')

  // The attended appointment IS the attended event - the one the ad platforms
  // most need and never receive. Recording it on the appointment without moving
  // the lead would leave the signal stranded on the wrong row.
  if (status === 'attended') {
    const { data: lead } = await supabase
      .from('leads')
      .select('status')
      .eq('id', leadId)
      .maybeSingle()

    if (lead && lead.status === 'booked') {
      await supabase
        .from('leads')
        .update({ status: 'attended' })
        .eq('id', leadId)
        .eq('organization_id', organization.id)
    }
  }

  refresh(orgSlug, leadId)
}
