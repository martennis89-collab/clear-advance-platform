import type { SupabaseClient } from '@supabase/supabase-js'
import { dispatchTrackingEvent } from '@/lib/delivery/dispatch'
import type { ResolvedKey } from '@/lib/ingest/apiKeys'
import { notifyNewLead } from '@/lib/notify'
import { sendLeadConfirmation } from '@/lib/patient-email'
import { validateLeadPayload, type LeadPayload, type NewsletterConsent, type Touch } from '@/lib/validate'
import { subscribeFromForm } from '@/lib/newsletter/service'

/**
 * The visitor asked for the clinic's newsletter on the form. Recorded beside
 * the enquiry and never part of it: no column of `leads` is written, nothing
 * here touches `consent_marketing`, and a failure is logged and swallowed - an
 * enquiry is never lost because a newsletter could not be recorded.
 */
async function recordNewsletterRequest(
  admin: SupabaseClient,
  organization: { slug: string },
  organizationId: string,
  person: { email: string | null; name: string; leadId: string },
  consent: NewsletterConsent | null,
): Promise<void> {
  if (!consent || !person.email) return
  try {
    await subscribeFromForm(
      admin,
      organizationId,
      { email: person.email, first_name: person.name.trim().split(/\s+/)[0], lead_id: person.leadId, wording: consent.wording, wording_version: consent.wording_version, form: consent.form, url: consent.url },
      new Date().toISOString(),
    )
  } catch (err) {
    // The tenant and what failed, never the person.
    console.error('[leads] newsletter request not recorded', { organization: organization.slug }, err instanceof Error ? err.message : err)
  }
}

/**
 * The one way a lead is created.
 *
 *   landing-page form  ->  POST /api/v1/leads      ┐
 *                                                  ├─>  createLead  ->  leads table
 *   chat assistant     ->  POST /api/v1/assistant  ┘
 *
 * This used to live inline in the ingestion route. It moved here, unchanged,
 * the day a second caller appeared: a conversation that ends in "please call
 * me" is the same enquiry as a completed questionnaire and must get the same
 * validation, the same idempotency, the same emails and the same conversion
 * event. Two copies of this would drift, and the drift would show up as a
 * patient nobody rang.
 *
 * The caller has already decided WHICH organisation this is (from an API key,
 * or from a signed assistant session). Nothing in `body` can change that.
 */

/** Where the enquiry was made. Not attribution: utm_* says what brought them. */
export type LeadSource = 'landing_page' | 'chatbot'

/** The organisation fields the emails need. Same shape the API key resolves to. */
export type LeadOrganization = ResolvedKey['organization']

export type CreateLeadResult =
  | {
      ok: true
      leadId: string
      /** True when this event_id (or external id) already had a lead. */
      deduplicated: boolean
      consentMarketing: boolean
    }
  | { ok: false; kind: 'invalid_input'; field: string }
  | { ok: false; kind: 'server_error' }

/** Postgres unique_violation - our (organization_id, event_id) index. */
const UNIQUE_VIOLATION = '23505'

function pick(touch: Touch, key: string): string | null {
  const value = touch[key]
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 300) : null
}

export async function createLead(
  admin: SupabaseClient,
  args: {
    organizationId: string
    organization: LeadOrganization
    body: LeadPayload
    source?: LeadSource
    /**
     * Marks the lead as test data whatever the destination says. Used by the
     * assistant's internal preview, so an operator trying the chat can never
     * leave a row that looks like a patient. It can only add the flag: a real
     * enquiry is never made deletable from here.
     */
    forceTest?: boolean
  },
): Promise<CreateLeadResult> {
  const { organizationId, organization, body } = args

  const validated = validateLeadPayload(body, organization.default_phone_country)
  if (!validated.ok) return { ok: false, kind: 'invalid_input', field: validated.field }

  const lead = validated.lead
  const last = lead.last_touch

  // Recorded now, from the destination's own setting, and never revisited. If
  // this were derived later a real patient would become deletable the moment
  // someone toggled test mode, which is exactly the mistake worth designing out.
  const { data: destination } = await admin
    .from('integrations')
    .select('test_mode')
    .eq('organization_id', organizationId)
    .maybeSingle()

  // Where this enquiry came from, if another system owns it. Storing the pair is
  // what lets a later outcome find the lead by the id the CRM knows, and what
  // makes a re-forwarded enquiry link to the one patient instead of splitting
  // them in two. Dropped silently before, which made the reverse lookup dead
  // code that nobody would notice until an outcome went missing.
  const sourceSystem =
    typeof body?.source_system === 'string' && /^[a-z0-9_-]{1,32}$/.test(body.source_system)
      ? body.source_system
      : null
  const sourceLeadId =
    sourceSystem &&
    typeof body?.source_lead_id === 'string' &&
    body.source_lead_id.trim().length > 0 &&
    body.source_lead_id.length <= 200
      ? body.source_lead_id.trim()
      : null

  const row = {
    organization_id: organizationId,
    is_test: args.forceTest === true || destination?.test_mode === true,
    source_system: sourceLeadId ? sourceSystem : null,
    source_lead_id: sourceLeadId,
    name: lead.name,
    phone_e164: lead.phone_e164,
    email: lead.email,
    consent_privacy: lead.consent_privacy,
    consent_marketing: lead.consent_marketing,
    source: args.source ?? 'landing_page',
    event_id: lead.event_id,
    landing_page: lead.landing_page,
    referrer: lead.referrer,
    first_touch: lead.first_touch,
    last_touch: last,
    utm_source: pick(last, 'utm_source'),
    utm_medium: pick(last, 'utm_medium'),
    utm_campaign: pick(last, 'utm_campaign'),
    utm_content: pick(last, 'utm_content'),
    utm_term: pick(last, 'utm_term'),
    campaign_id: pick(last, 'campaign_id'),
    adset_id: pick(last, 'adset_id'),
    ad_id: pick(last, 'ad_id'),
    // validateLeadPayload also strips these from touch JSON. The explicit
    // guards keep the final storage boundary obvious and defensive.
    fbclid: lead.consent_marketing ? pick(last, 'fbclid') : null,
    gclid: lead.consent_marketing ? pick(last, 'gclid') : null,
    wbraid: lead.consent_marketing ? pick(last, 'wbraid') : null,
    gbraid: lead.consent_marketing ? pick(last, 'gbraid') : null,
    fbp: lead.consent_marketing ? lead.fbp : null,
    fbc: lead.consent_marketing ? lead.fbc : null,
    qualification: lead.qualification,
  }

  const { data, error } = await admin.from('leads').insert(row).select('id').single()

  if (error) {
    // The landing page retries on timeout. A retry carries the same event_id, so
    // the second attempt lands here and must return the first lead, not a new one.
    if (error.code === UNIQUE_VIOLATION) {
      type ExistingLead = { id: string; qualification: Record<string, string> | null }
      let existing: ExistingLead | null = null
      if (lead.event_id) {
        const result = await admin
          .from('leads')
          .select('id, qualification')
          .eq('organization_id', organizationId)
          .eq('event_id', lead.event_id)
          .maybeSingle()
        existing = result.data as ExistingLead | null
      }
      // Older Zubite rows predate event_id but already carry this stable
      // external identity. A retry after a lost response must still recover
      // their Clear Advance id instead of failing forever on the unique index.
      if (!existing && sourceSystem && sourceLeadId) {
        const result = await admin
          .from('leads')
          .select('id, qualification')
          .eq('organization_id', organizationId)
          .eq('source_system', sourceSystem)
          .eq('source_lead_id', sourceLeadId)
          .maybeSingle()
        existing = result.data as ExistingLead | null
      }
      if (existing) {
        // A repeat post is not always a retry. A landing page may ask some of
        // its questions after the enquiry is already saved - answers a patient
        // would abandon if made to give them before leaving a phone number - and
        // re-post with the same event_id to attach them. Merging here is what
        // stops the idempotency check, which exists to protect the row, from
        // silently discarding them.
        //
        // Read-then-write rather than a jsonb || update, because the client
        // cannot express one. Two submissions racing could drop an answer; one
        // person filling one form in sequence cannot, and that is the only
        // caller this path has.
        if (lead.qualification) {
          const merged = {
            ...((existing.qualification as Record<string, string> | null) ?? {}),
            ...lead.qualification,
          }
          await admin
            .from('leads')
            .update({ qualification: merged })
            .eq('id', existing.id)
            .eq('organization_id', organizationId)
        }
        // The same for a newsletter request made on the thank-you step, after the enquiry was saved.
        await recordNewsletterRequest(admin, organization, organizationId, { email: lead.email, name: lead.name, leadId: existing.id }, lead.newsletter)
        return {
          ok: true,
          leadId: existing.id,
          deduplicated: true,
          consentMarketing: lead.consent_marketing,
        }
      }
    }
    // Log the tenant and the failure, never the patient's details.
    console.error('[leads] insert failed', {
      organization: organization.slug,
      code: error.code,
    })
    return { ok: false, kind: 'server_error' }
  }

  // Awaited, not fire-and-forget: a serverless instance can be frozen the moment
  // the response is returned, and a notification nobody sent is worse than a
  // slightly slower 201. notifyNewLead never throws.
  // The patient's confirmation and the clinic's alert are independent: neither
  // throws, and one failing must not stop the other.
  await sendLeadConfirmation({
    organization,
    lead: { name: lead.name, email: lead.email, phone_e164: lead.phone_e164 },
  })
  await notifyNewLead({
    organization,
    lead: {
      id: data.id,
      name: lead.name,
      phone_e164: lead.phone_e164,
      email: lead.email,
      utm_source: row.utm_source,
      utm_campaign: row.utm_campaign,
      utm_content: row.utm_content,
      qualification: lead.qualification,
    },
  })

  await recordNewsletterRequest(admin, organization, organizationId, { email: lead.email, name: lead.name, leadId: String(data.id) }, lead.newsletter)

  return {
    ok: true,
    leadId: String(data.id),
    deduplicated: false,
    consentMarketing: lead.consent_marketing,
  }
}

/**
 * Send this lead's `lead_created` event now instead of waiting for the cron.
 *
 * Run after the response (Next's `after`). The queue remains the durable source
 * of truth, so a failed or interrupted attempt is retried by the scheduled
 * dispatcher without making the visitor wait on Meta. The event row itself was
 * written by the database trigger on insert - this only delivers it, so calling
 * it for a deduplicated lead cannot create a second conversion.
 */
export async function deliverLeadCreated(admin: SupabaseClient, leadId: string): Promise<void> {
  try {
    const { data: event, error: eventError } = await admin
      .from('tracking_events')
      .select('id')
      .eq('lead_id', leadId)
      .eq('event_name', 'lead_created')
      .maybeSingle()
    if (eventError) throw eventError
    if (event) await dispatchTrackingEvent(event.id, admin)
  } catch (err) {
    console.error('[leads] immediate delivery failed', err instanceof Error ? err.message : err)
  }
}
