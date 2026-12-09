'use server'

import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { requireOrgMember, requireOrgOperator } from '@/lib/auth'
import { alertClinicIfReady, type AlertStore } from '@/lib/booking-alert'
import { fetchAlertState, isSettled, supersedes, type AlertState } from '@/lib/alert-delivery'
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

/**
 * The "ready to book" alert's storage, on the service-role client.
 *
 * Service role because the claim must not depend on the caller: whoever moves the
 * lead, the marker is set once, and a clinic user cannot clear it to be mailed
 * again. Every query is still scoped to the organisation the guard resolved.
 */
function alertStore(): AlertStore {
  const admin = createSupabaseAdminClient()
  return {
    async claim(leadId, organizationId) {
      // Atomic first-one-wins: matches only while the lead is still Qualified and
      // has never been alerted, so two quick saves cannot both send.
      const { data, error } = await admin
        .from('leads')
        .update({ clinic_alerted_at: new Date().toISOString() })
        .eq('id', leadId)
        .eq('organization_id', organizationId)
        .eq('status', 'qualified')
        .is('clinic_alerted_at', null)
        .select('id, name, phone_e164, email, qualification')
        .maybeSingle()
      if (error) {
        // Also what a database without migration 0029 returns: no alert, no crash.
        console.error('[booking-alert] claim failed', { lead: leadId, code: error.code })
        return null
      }
      return data
    },
    async release(leadId, organizationId) {
      const { error } = await admin
        .from('leads')
        .update({ clinic_alerted_at: null })
        .eq('id', leadId)
        .eq('organization_id', organizationId)
      if (error) console.error('[booking-alert] release failed', { lead: leadId })
    },
    async record(leadId, organizationId, sent) {
      // Also what a database without migration 0041 returns: the alert went out,
      // its delivery is simply not shown.
      const { error } = await admin
        .from('leads')
        .update({ clinic_alert_email_id: sent.email_id, clinic_alert_to: sent.to, clinic_alert_status: 'sent', clinic_alert_status_at: new Date().toISOString() })
        .eq('id', leadId)
        .eq('organization_id', organizationId)
      if (error) console.error('[booking-alert] delivery record failed', { lead: leadId, code: error.code })
    },
  }
}

export interface ClinicAlertView {
  alerted_at: string | null
  to: string | null
  status: AlertState | null
  status_at: string | null
  /** False for an alert sent before delivery was tracked: there is nothing to follow. */
  followable: boolean
}

/**
 * What is known right now about the clinic alert of one lead. Called by the lead
 * page while the outcome is still open, so whoever qualified the lead sees it
 * change without reloading.
 *
 * Any member of the organisation may ask: it is their own lead and their own
 * clinic's address. While the state is not final the mail provider is asked
 * once; what it says is stored by the service role, never by the caller.
 */
export async function clinicAlertStatus(orgSlug: string, leadId: string): Promise<ClinicAlertView | null> {
  const { organization } = await requireOrgMember(orgSlug)
  const supabase = await createSupabaseServerClient()
  const { data } = await supabase
    .from('leads')
    .select('clinic_alerted_at, clinic_alert_email_id, clinic_alert_to, clinic_alert_status, clinic_alert_status_at')
    .eq('id', leadId)
    .eq('organization_id', organization.id)
    .maybeSingle()
  if (!data) return null
  let status = (data.clinic_alert_status as AlertState | null) ?? null
  let statusAt = (data.clinic_alert_status_at as string | null) ?? null
  const emailId = (data.clinic_alert_email_id as string | null) ?? null

  if (emailId && !isSettled(status)) {
    const reported = await fetchAlertState(emailId, process.env.RESEND_API_KEY)
    if (reported && supersedes(reported, status)) {
      const at = new Date().toISOString()
      const { error } = await createSupabaseAdminClient()
        .from('leads')
        .update({ clinic_alert_status: reported, clinic_alert_status_at: at })
        .eq('id', leadId)
        .eq('organization_id', organization.id)
        .eq('clinic_alert_email_id', emailId)
      if (!error) { status = reported; statusAt = at }
    }
  }
  return { alerted_at: (data.clinic_alerted_at as string | null) ?? null, to: (data.clinic_alert_to as string | null) ?? null, status, status_at: statusAt, followable: !!emailId }
}

export async function updateLeadStatus(formData: FormData) {
  const orgSlug = String(formData.get('org') ?? '')
  const leadId = String(formData.get('lead_id') ?? '')
  const status = formData.get('status')
  const note = String(formData.get('booking_note') ?? '').trim().slice(0, 1000) || null

  if (!isLeadStatus(status)) throw new Error('invalid_status')

  const { organization } = await requireOrgOperator(orgSlug)
  const supabase = await createSupabaseServerClient()

  const { error } = await supabase
    .from('leads')
    .update({ status })
    .eq('id', leadId)
    .eq('organization_id', organization.id)

  if (error) throw new Error('status_update_failed')

  if (status === 'qualified') {
    // A separate write from the stage change, so a problem saving the note can
    // never undo or block the stage itself.
    if (note) {
      const { error: noteError } = await supabase
        .from('leads')
        .update({ booking_note: note })
        .eq('id', leadId)
        .eq('organization_id', organization.id)
      if (noteError) console.error('[booking-alert] note not saved', { lead: leadId })
    }

    // Confirmed by a person: tell the clinic, once. After the response, so a slow
    // mail provider never makes saving a stage feel slow.
    after(async () => {
      try {
        await alertClinicIfReady({ store: alertStore(), organization, leadId, note })
      } catch (err) {
        console.error('[booking-alert] failed', { lead: leadId }, err)
      }
    })
  }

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

/**
 * The agency's working notes on a lead ("tried to call, waiting for a call back").
 *
 * Platform admins only, which RLS enforces independently of this check (migration
 * 0031). Deliberately not requireOrgOperator: a clinic user is an operator of their
 * own organisation and must not be able to read or write these. The organisation is
 * resolved through the signed-in user's own client, and the lead is tied to it by a
 * composite foreign key, so a lead id from another organisation cannot be written to.
 */
async function requireNoteWriter(orgSlug: string) {
  const context = await requireOrgMember(orgSlug)
  if (!context.session.profile?.is_platform_admin) throw new Error('forbidden')
  return context
}

export async function addLeadNote(formData: FormData) {
  const orgSlug = String(formData.get('org') ?? '')
  const leadId = String(formData.get('lead_id') ?? '')
  const body = String(formData.get('body') ?? '').trim().slice(0, 2000)
  if (!body) return

  const { organization } = await requireNoteWriter(orgSlug)
  const supabase = await createSupabaseServerClient()

  const { error } = await supabase.from('lead_notes').insert({
    organization_id: organization.id,
    lead_id: leadId,
    body,
  })
  // Never the note itself or the patient: the org and the lead id only.
  if (error) {
    console.error('[lead-notes] not saved', { org: orgSlug, lead: leadId, code: error.code })
    throw new Error('note_save_failed')
  }

  refresh(orgSlug, leadId)
}

export async function deleteLeadNote(formData: FormData) {
  const orgSlug = String(formData.get('org') ?? '')
  const leadId = String(formData.get('lead_id') ?? '')
  const noteId = String(formData.get('note_id') ?? '')

  const { organization } = await requireNoteWriter(orgSlug)
  const supabase = await createSupabaseServerClient()

  const { error } = await supabase
    .from('lead_notes')
    .delete()
    .eq('id', noteId)
    .eq('organization_id', organization.id)
  if (error) throw new Error('note_delete_failed')

  refresh(orgSlug, leadId)
}
