/**
 * Follow-up storage: the small reads and writes everything else is built from.
 *
 * Every function takes the Supabase client it should use. A Server Action
 * passes the signed-in user's client, so RLS decides what it may touch; the
 * worker passes the service-role client, which has no user and must therefore
 * scope every query by organization_id itself - which is why every query here
 * carries one, whoever is calling.
 *
 * Nothing in this folder logs a name, an address or a message. Errors carry a
 * Postgres code and nothing else.
 */
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { L, LeadState } from './domain'

export type Db = SupabaseClient

/** Who is acting. The worker and the sweep are 'system'; a provider callback is 'webhook'. */
export interface Actor {
  userId: string | null
  source: 'staff' | 'system' | 'webhook'
}
export const SYSTEM: Actor = { userId: null, source: 'system' }

/** A refusal the person at the screen should read, in their language. */
export class FollowupError extends Error {
  text: L
  constructor(text: L) {
    super(text.en)
    this.name = 'FollowupError'
    this.text = text
  }
}
export const NOT_FOUND: L = { bg: 'Запитването не е намерено.', en: 'The lead was not found.' }
export const STALE: L = {
  bg: 'Някой друг промени това запитване междувременно. Презаредете страницата и опитайте отново.',
  en: 'This lead was changed by someone else. Reload and try again.',
}

interface Result<T> {
  data: T | null
  error: { code?: string; message?: string } | null
}
const UNIQUE_VIOLATION = '23505'

/** Unwrap a query, turning a database error into an exception that carries only its code. */
export async function must<T>(query: PromiseLike<Result<T>>, what: string): Promise<T> {
  const { data, error } = await query
  if (error) throw new Error(`followups: ${what} failed (${error.code ?? 'unknown'})`)
  return data as T
}

/** Insert where "already there" is the expected answer to a repeated cause. True when a row was written. */
export async function insertOnce(db: Db, table: string, row: Record<string, unknown>, what: string): Promise<boolean> {
  const { error } = await db.from(table).insert(row)
  if (!error) return true
  if (error.code === UNIQUE_VIOLATION) return false
  throw new Error(`followups: ${what} failed (${error.code ?? 'unknown'})`)
}

// ------------------------------------------------------------------ settings
export interface Settings {
  organization_id: string
  enabled: boolean
  enabled_at: string | null
  sending_enabled: boolean
  paused: boolean
  quiet_from: number
  quiet_to: number
  purposes_approved: Record<string, boolean>
  sender_name: string | null
  links: Record<string, string>
  brand: { phone?: string; email?: string; address?: string; color?: string; footer?: string }
}

export async function getSettings(db: Db, orgId: string): Promise<Settings | null> {
  const row = await must<Settings>(
    db.from('followup_settings').select('*').eq('organization_id', orgId).maybeSingle(),
    'settings read',
  )
  if (!row) return null
  return { ...row, purposes_approved: row.purposes_approved ?? {}, links: row.links ?? {}, brand: row.brand ?? {} }
}

export interface OrgInfo {
  id: string
  slug: string
  name: string
  locale: 'bg' | 'en'
  timezone: string
  patient_email_from: string | null
  patient_email_reply_to: string | null
}

export async function getOrg(db: Db, orgId: string): Promise<OrgInfo> {
  const row = await must<OrgInfo>(db.from('organizations').select('*').eq('id', orgId).maybeSingle(), 'organisation read')
  if (!row) throw new Error('followups: organisation not found')
  return row
}

/** The database half of the kill switch. Anything but an explicit "not paused" is paused. */
export async function globalPaused(db: Db): Promise<boolean> {
  const row = await must<{ sending_paused: boolean }>(
    db.from('followup_global').select('*').eq('id', true).maybeSingle(),
    'global switch read',
  )
  return row?.sending_paused !== false
}

// ------------------------------------------------------------------ state
/** One row of the view `followup_lead_state` (migration 0034). */
export interface StateRow extends LeadState {
  lead_id: string
  organization_id: string
  lead_created_at: string
  consent_privacy: boolean
  consent_marketing: boolean
  has_email: boolean
  appointment_id: string | null
  followup_id: string | null
  post_stage: string | null
  service: string | null
  owner_user_id: string | null
  last_stage: string | null
  version: number
  stage_changed: boolean
}

export async function loadState(db: Db, orgId: string, leadId: string): Promise<StateRow | null> {
  return must<StateRow>(
    db.from('followup_lead_state').select('*').eq('organization_id', orgId).eq('lead_id', leadId).maybeSingle(),
    'state read',
  )
}

// ------------------------------------------------------------------ history
export async function logEvent(
  db: Db,
  orgId: string,
  leadId: string,
  kind: string,
  actor: Actor,
  o: { from?: string | null; to?: string | null; detail?: Record<string, unknown>; on?: string | null; idem?: string | null } = {},
): Promise<void> {
  await insertOnce(
    db,
    'followup_events',
    {
      organization_id: orgId,
      lead_id: leadId,
      kind,
      from_stage: o.from ?? null,
      to_stage: o.to ?? null,
      detail: o.detail ?? {},
      effective_on: o.on ?? null,
      actor_user_id: actor.userId,
      source: actor.source,
      idem_key: o.idem ?? null,
    },
    'event write',
  )
}

// ------------------------------------------------------------------ tasks
/** Create a task once: the same origin key never creates a second one. */
export async function addTask(
  db: Db,
  orgId: string,
  i: { lead_id: string; kind: string; title: string; detail?: string; due_on: string; origin: string; origin_key?: string | null; owner_user_id?: string | null },
): Promise<boolean> {
  return insertOnce(
    db,
    'followup_tasks',
    {
      organization_id: orgId,
      lead_id: i.lead_id,
      kind: i.kind,
      title: i.title.slice(0, 200),
      detail: (i.detail ?? '').slice(0, 500) || null,
      due_on: i.due_on,
      owner_user_id: i.owner_user_id ?? null,
      origin: i.origin,
      origin_key: i.origin_key ?? null,
    },
    'task write',
  )
}

export async function closeTasks(
  db: Db,
  orgId: string,
  leadId: string,
  status: 'done' | 'dismissed',
  actor: Actor,
  kind?: string,
): Promise<void> {
  let query = db
    .from('followup_tasks')
    .update({ status, done_by: actor.userId, done_at: new Date().toISOString() })
    .eq('organization_id', orgId)
    .eq('lead_id', leadId)
    .eq('status', 'open')
  if (kind) query = query.eq('kind', kind)
  await must(query, 'task close')
}

// ------------------------------------------------------------------ permissions
/**
 * Current permission per purpose: the latest recorded decision wins.
 *
 * With nothing recorded, the answer is no - with one exception. Someone who
 * sent an enquiry and accepted the privacy notice asked to be contacted about
 * it, so `service` is taken from `leads.consent_privacy`. That is the same
 * basis lib/patient-email.ts already acts on. It covers `service` only: an
 * enquiry is not permission to follow up a consultation, and not marketing
 * consent, whatever `leads.consent_marketing` says about ad cookies.
 */
export async function permissionsOf(db: Db, orgId: string, row: Pick<StateRow, 'lead_id' | 'consent_privacy'>): Promise<Record<string, boolean>> {
  const rows = await must<{ purpose: string; granted: boolean }[]>(
    db.from('followup_consents').select('*').eq('organization_id', orgId).eq('lead_id', row.lead_id).order('created_at', { ascending: true }),
    'consent read',
  )
  const out: Record<string, boolean> = { service: row.consent_privacy === true, follow_up: false, marketing: false }
  for (const consent of rows ?? []) out[consent.purpose] = consent.granted === true
  return out
}

/** The form a suppressed address is stored and looked up in. */
export function addressHash(address: string): string {
  return createHash('sha256').update(address.trim().toLowerCase()).digest('hex')
}

export async function suppress(
  db: Db,
  orgId: string,
  i: { address: string; reason: 'opt_out' | 'hard_bounce' | 'complaint' | 'manual'; lead_id?: string | null; source: string },
): Promise<void> {
  if (!i.address.trim()) return
  await insertOnce(
    db,
    'followup_suppressions',
    { organization_id: orgId, channel: 'email', address_hash: addressHash(i.address), reason: i.reason, lead_id: i.lead_id ?? null, source: i.source },
    'suppression write',
  )
}

export async function isSuppressed(db: Db, orgId: string, address: string | null | undefined): Promise<boolean> {
  if (!address?.trim()) return false
  const row = await must<{ id: string }>(
    db.from('followup_suppressions').select('*').eq('organization_id', orgId).eq('channel', 'email').eq('address_hash', addressHash(address)).maybeSingle(),
    'suppression read',
  )
  return !!row
}

/** The one place the follow-up code reads a person's contact details. Never logged. */
export async function leadContact(db: Db, orgId: string, leadId: string): Promise<{ name: string; email: string | null } | null> {
  return must<{ name: string; email: string | null }>(
    db.from('leads').select('*').eq('organization_id', orgId).eq('id', leadId).maybeSingle(),
    'lead read',
  )
}
