/** Row shapes for the V0.1-V0.5 tables. Kept in step with supabase/migrations/. */

export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer'

export type LeadStatus =
  | 'new'
  | 'contacted'
  | 'qualified'
  | 'booked'
  | 'attended'
  | 'won'
  | 'lost'

export type AppointmentStatus = 'scheduled' | 'attended' | 'no_show' | 'cancelled'

export interface Organization {
  id: string
  slug: string
  name: string
  domain: string | null
  client_type: 'lead_generation' | 'ecommerce'
  locale: 'bg' | 'en'
  default_phone_country: string
  industry: string
  currency: string
  timezone: string
  status: 'active' | 'paused' | 'archived'
  notification_email: string | null
  /** Clinic address for the one-off "confirmed lead, call to book" email. Null disables it. */
  booking_alert_email: string | null
  /** From header for mail to patients. Null disables patient email entirely. */
  patient_email_from: string | null
  patient_email_reply_to: string | null
  /** Set when a partner (Zubite) created this client and still holds its own key for it. */
  managed_by_partner_id: string | null
  external_ref: string | null
  created_at: string
}

export interface Profile {
  id: string
  email: string | null
  full_name: string | null
  is_platform_admin: boolean
  created_at: string
}

export interface Lead {
  id: string
  organization_id: string
  created_at: string
  updated_at: string
  name: string
  phone_e164: string
  email: string | null
  consent_privacy: boolean
  consent_marketing: boolean
  source: string
  status: LeadStatus
  event_id: string | null
  landing_page: string | null
  referrer: string | null
  utm_source: string | null
  utm_medium: string | null
  utm_campaign: string | null
  utm_content: string | null
  utm_term: string | null
  campaign_id: string | null
  adset_id: string | null
  ad_id: string | null
  fbclid: string | null
  gclid: string | null
  wbraid: string | null
  gbraid: string | null
  fbp: string | null
  fbc: string | null
  /** Landing-page quiz answers. Clinic context only - never sent onward. */
  qualification: Record<string, string> | null
  /** Note from the qualifying call, shown to the clinic. */
  booking_note: string | null
  /** When the clinic was alerted that this lead is ready to book. */
  clinic_alerted_at: string | null
  /** The mail provider's id of that alert. Null for alerts sent before delivery was tracked. */
  clinic_alert_email_id: string | null
  /** Where the alert was sent. */
  clinic_alert_to: string | null
  /** Last delivery state the provider reported (lib/alert-delivery.ts). */
  clinic_alert_status: 'sent' | 'delayed' | 'delivered' | 'opened' | 'bounced' | 'complained' | 'failed' | null
  clinic_alert_status_at: string | null
}

export interface LeadStatusHistory {
  id: string
  organization_id: string
  lead_id: string
  from_status: LeadStatus | null
  to_status: LeadStatus
  changed_by: string | null
  note: string | null
  created_at: string
}

export interface LeadNote {
  id: string
  organization_id: string
  lead_id: string
  body: string
  created_by: string | null
  created_at: string
}

export interface Appointment {
  id: string
  organization_id: string
  lead_id: string
  scheduled_at: string
  status: AppointmentStatus
  note: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface Sale {
  id: string
  organization_id: string
  lead_id: string
  /** Integer minor units. See lib/money.ts - never a float. */
  amount_minor: number
  currency: string
  occurred_at: string
  note: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export type TrackingEventName =
  | 'lead_created'
  | 'lead_qualified'
  | 'appointment_booked'
  | 'appointment_attended'
  | 'sale'

export interface TrackingEvent {
  id: string
  organization_id: string
  lead_id: string
  event_name: TrackingEventName
  occurred_at: string
  value_minor: number | null
  currency: string | null
  /** Deduplication key sent to the ad platform alongside the event. */
  event_id: string
  source_id: string | null
  created_at: string
}
