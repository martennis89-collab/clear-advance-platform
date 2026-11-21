import type { SupabaseClient } from '@supabase/supabase-js'
import {
  publicConfig,
  type AssistantRow,
  type AssistantSessionRow,
  type PublicAssistantConfig,
} from '@/lib/assistant/config'
import { runTurn, sanitiseHistory, sanitiseMessage } from '@/lib/assistant/engine'
import { submitAssistantLead } from '@/lib/assistant/lead'
import type { AssistantProvider } from '@/lib/assistant/provider'
import { bearerSessionToken, signSessionToken, verifySessionToken } from '@/lib/assistant/session'
import { logAction, sanitiseClientAction } from '@/lib/assistant/transcript'
import { clientIp, rateLimit } from '@/lib/ingest/rateLimit'
import { deliverLeadCreated, type LeadOrganization } from '@/lib/leads/create'

/**
 * The assistant's public HTTP surface, as plain Request -> Response functions.
 *
 * The Next route files are three-line wrappers around these. Keeping the logic
 * here, with its dependencies passed in, is what lets the same code run under
 * the tests and the internal demo against a real schema and a model stand-in.
 *
 * These endpoints are called from a public web page, so nothing a caller sends
 * is believed:
 *
 *   - The global switch (ASSISTANT_ENABLED) and the per-assistant switch must
 *     both be on before a public visitor gets anything.
 *   - The Origin must be on the assistant's allow-list. That stops other sites
 *     embedding it; it does not stop a script, which can send any Origin.
 *   - So the things that actually bound abuse are server-side: a signed,
 *     expiring session token; per-IP rate limits; a per-session message
 *     allowance; and per-assistant daily session and token ceilings enforced
 *     atomically in the database. A scripted attacker gets what one visitor
 *     gets, and the day's total cannot exceed the ceiling.
 *   - The tenant is never chosen by the caller after the first request: it is
 *     read from the session row the token names.
 */

export interface AssistantDeps {
  admin: SupabaseClient
  provider: AssistantProvider | null
  /** Run work after the response is sent (Next's `after`). */
  afterResponse: (work: () => Promise<void>) => void
}

const SESSION_TTL_MINUTES = 120

const ORGANIZATION_COLUMNS =
  'id, slug, name, timezone, locale, default_phone_country, client_type, status, notification_email, patient_email_from, patient_email_reply_to'

type OrganizationRow = LeadOrganization & { id: string; status: string }

export function assistantGloballyEnabled(): boolean {
  return process.env.ASSISTANT_ENABLED === 'true'
}

function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = { Vary: 'Origin', 'Cache-Control': 'private, no-store' }
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin
    headers['Access-Control-Allow-Headers'] = 'authorization, content-type'
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
    headers['Access-Control-Max-Age'] = '600'
  }
  return headers
}

function json(body: unknown, status: number, origin: string | null, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(origin), ...extra },
  })
}

/**
 * Preflight. It cannot know which assistant the real request is for, so it
 * allows the browser to ask; the real request is what gets checked.
 */
export function handleOptions(request: Request): Response {
  return new Response(null, { status: 204, headers: corsHeaders(request.headers.get('origin')) })
}

function limited(key: string, limit: number, windowSeconds: number, origin: string | null): Response | null {
  const result = rateLimit(key, limit, windowSeconds)
  if (result.allowed) return null
  return json({ ok: false, error: 'rate_limited' }, 429, origin, {
    'Retry-After': String(result.retryAfterSeconds),
  })
}

/** Exact match on scheme + host + port. No wildcards, no suffix matching. */
export function originAllowed(assistant: AssistantRow, origin: string | null): boolean {
  if (!origin) return false
  return (assistant.allowed_origins ?? []).includes(origin)
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    // A visitor's message is a few hundred characters; anything approaching
    // this is not a conversation.
    const text = await request.text()
    if (text.length > 40000) return null
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function organizationOf(admin: SupabaseClient, id: string): Promise<OrganizationRow | null> {
  const { data } = await admin.from('organizations').select(ORGANIZATION_COLUMNS).eq('id', id).maybeSingle()
  const organization = data as OrganizationRow | null
  if (!organization || organization.status !== 'active' || organization.client_type === 'ecommerce') {
    return null
  }
  return organization
}

async function assistantByPublicId(admin: SupabaseClient, publicId: unknown): Promise<AssistantRow | null> {
  if (typeof publicId !== 'string' || !/^ca_as_[A-Za-z0-9_-]{16,64}$/.test(publicId)) return null
  const { data } = await admin.from('assistants').select('*').eq('public_id', publicId).maybeSingle()
  return (data as AssistantRow | null) ?? null
}

/** GET config: what the widget needs to draw itself, for an allowed page only. */
export async function handleConfig(request: Request, deps: AssistantDeps): Promise<Response> {
  const origin = request.headers.get('origin')
  const ip = clientIp(request.headers)
  const tooMany = limited(`assistant-config:${ip}`, 60, 60, origin)
  if (tooMany) return tooMany

  // One answer for "off", "unknown", "not your page": nothing to enumerate.
  const hidden = () => json({ ok: false, error: 'unavailable' }, 404, null)
  if (!assistantGloballyEnabled()) return hidden()

  const assistant = await assistantByPublicId(deps.admin, new URL(request.url).searchParams.get('assistant'))
  if (!assistant || !assistant.enabled || !originAllowed(assistant, origin)) return hidden()
  const organization = await organizationOf(deps.admin, assistant.organization_id)
  if (!organization) return hidden()

  return json({ ok: true, config: publicConfig(assistant, organization.name) }, 200, origin)
}

/** POST session: the visitor accepted the notice and wants to talk. */
export async function handleSession(request: Request, deps: AssistantDeps): Promise<Response> {
  const origin = request.headers.get('origin')
  const ip = clientIp(request.headers)
  // Opening a session is the expensive-to-abuse step: it is what a script
  // would loop on. Tight per IP, and capped per day in the database.
  const tooMany = limited(`assistant-session:${ip}`, 6, 600, origin)
  if (tooMany) return tooMany

  const hidden = () => json({ ok: false, error: 'unavailable' }, 404, null)
  if (!assistantGloballyEnabled()) return hidden()

  const body = await readJson(request)
  if (!body) return json({ ok: false, error: 'invalid_json' }, 400, origin)
  const assistant = await assistantByPublicId(deps.admin, body.assistant)
  if (!assistant || !assistant.enabled || !originAllowed(assistant, origin)) return hidden()
  const organization = await organizationOf(deps.admin, assistant.organization_id)
  if (!organization) return hidden()

  // No message is processed before the visitor has seen the AI notice.
  if (body.notice_accepted !== true) {
    return json({ ok: false, error: 'notice_required' }, 400, origin)
  }
  // A field no person can see. Something filled it in; that something is not a patient.
  if (typeof body.website === 'string' && body.website.length > 0) return hidden()

  return openSession(deps.admin, assistant, organization.name, 'public', origin)
}

async function openSession(
  admin: SupabaseClient,
  assistant: AssistantRow,
  organizationName: string,
  mode: 'public' | 'preview',
  origin: string | null,
): Promise<Response> {
  const config = publicConfig(assistant, organizationName)
  const { data, error } = await admin.rpc('assistant_open_session', {
    p_assistant: assistant.id,
    p_mode: mode,
    p_ttl_minutes: SESSION_TTL_MINUTES,
    p_notice: config.notice_version,
  })
  const row = (Array.isArray(data) ? data[0] : data) as
    | { o_session: string | null; o_refused: string | null }
    | null
  if (error || !row) {
    console.error('[assistant] open session failed', { assistant: assistant.id, code: error?.code })
    return json({ ok: false, error: 'server_error' }, 500, origin)
  }
  if (!row.o_session) {
    // The day's ceiling. Said plainly so the widget can show the form instead.
    return json({ ok: false, error: row.o_refused === 'session_budget' ? 'busy' : 'unavailable' }, 503, origin)
  }
  const expiresAt = new Date(Date.now() + SESSION_TTL_MINUTES * 60 * 1000)
  return json(
    {
      ok: true,
      mode,
      token: signSessionToken(row.o_session, expiresAt),
      expires_at: expiresAt.toISOString(),
      config,
    },
    200,
    origin,
  )
}

/**
 * A preview session for a signed-in platform operator.
 *
 * The caller (an /admin route) has already established who is asking. Preview
 * works while the assistant is still disabled - that is its purpose - can read
 * draft knowledge, and can only ever produce test leads.
 */
export async function openPreviewSession(
  admin: SupabaseClient,
  args: { organizationId: string; service: string },
): Promise<Response> {
  const { data } = await admin
    .from('assistants')
    .select('*')
    .eq('organization_id', args.organizationId)
    .eq('service', args.service)
    .maybeSingle()
  const assistant = data as AssistantRow | null
  if (!assistant) return json({ ok: false, error: 'not_found' }, 404, null)
  const organization = await organizationOf(admin, assistant.organization_id)
  if (!organization) return json({ ok: false, error: 'not_found' }, 404, null)
  return openSession(admin, assistant, organization.name, 'preview', null)
}

interface SessionContext {
  session: AssistantSessionRow
  assistant: AssistantRow
  organization: OrganizationRow
  config: PublicAssistantConfig
}

/**
 * Token -> session -> assistant -> organisation. Every step is a lookup by an
 * id the server wrote; nothing in the request body takes part.
 */
async function authorise(
  request: Request,
  deps: AssistantDeps,
): Promise<{ context: SessionContext } | { response: Response }> {
  const origin = request.headers.get('origin')
  const expired = () => ({ response: json({ ok: false, error: 'expired' }, 401, origin) })

  let sessionId: string | null
  try {
    sessionId = verifySessionToken(bearerSessionToken(request.headers.get('authorization')))
  } catch {
    return { response: json({ ok: false, error: 'server_error' }, 500, origin) }
  }
  if (!sessionId) return expired()

  const { data: sessionRow } = await deps.admin
    .from('assistant_sessions')
    .select('*')
    .eq('id', sessionId)
    .maybeSingle()
  const session = sessionRow as AssistantSessionRow | null
  if (!session || new Date(session.expires_at).getTime() <= Date.now()) return expired()

  const { data: assistantRow } = await deps.admin
    .from('assistants')
    .select('*')
    .eq('id', session.assistant_id)
    .eq('organization_id', session.organization_id)
    .maybeSingle()
  const assistant = assistantRow as AssistantRow | null
  if (!assistant) return expired()

  if (session.mode === 'public') {
    const unavailable = { response: json({ ok: false, error: 'unavailable' }, 404, null) }
    if (!assistantGloballyEnabled() || !assistant.enabled) return unavailable
    if (!originAllowed(assistant, origin)) return unavailable
  }

  const organization = await organizationOf(deps.admin, session.organization_id)
  if (!organization) return expired()

  return {
    context: { session, assistant, organization, config: publicConfig(assistant, organization.name) },
  }
}

/** POST message: one turn. */
export async function handleMessage(request: Request, deps: AssistantDeps): Promise<Response> {
  const origin = request.headers.get('origin')
  const ip = clientIp(request.headers)
  const tooMany = limited(`assistant-message:${ip}`, 15, 60, origin)
  if (tooMany) return tooMany

  const auth = await authorise(request, deps)
  if ('response' in auth) return auth.response
  const { session, assistant, organization, config } = auth.context

  // One person types one message at a time.
  const perSession = limited(`assistant-session-rate:${session.id}`, 8, 60, origin)
  if (perSession) return perSession

  const body = await readJson(request)
  if (!body) return json({ ok: false, error: 'invalid_json' }, 400, origin)
  const message = sanitiseMessage(body.message)
  if (!message) return json({ ok: false, error: 'invalid_input', field: 'message' }, 400, origin)

  try {
    const result = await runTurn(
      deps,
      { assistant, session, clinicName: config.clinic_name, serviceLabel: config.service_label },
      { message, history: sanitiseHistory(body.history) },
    )
    if (!result.ok) {
      const status = result.error === 'expired' || result.error === 'not_found' ? 401 : 429
      return json(result, result.error === 'server_error' ? 500 : status, origin)
    }
    return json(result, 200, origin)
  } catch (err) {
    console.error('[assistant] turn failed', {
      organization: organization.slug,
      reason: err instanceof Error ? err.message : 'unknown',
    })
    return json({ ok: false, error: 'server_error' }, 500, origin)
  }
}

/** POST lead: the visitor asked to be contacted. */
export async function handleLead(request: Request, deps: AssistantDeps): Promise<Response> {
  const origin = request.headers.get('origin')
  const ip = clientIp(request.headers)
  const tooMany = limited(`assistant-lead:${ip}`, 6, 600, origin)
  if (tooMany) return tooMany

  const auth = await authorise(request, deps)
  if ('response' in auth) return auth.response
  const { session, assistant, organization, config } = auth.context

  const body = await readJson(request)
  if (!body) return json({ ok: false, error: 'invalid_json' }, 400, origin)

  const result = await submitAssistantLead(
    deps,
    { assistant, session, organization, config },
    body,
    sanitiseHistory(body.history),
  )
  if (!result.ok) {
    // A form the visitor has to correct is not a failed enquiry; a server error is.
    if (result.error !== 'invalid_input') await logAction(deps.admin, session.id, 'lead_failed')
    return json(result, result.error === 'invalid_input' ? 400 : 500, origin)
  }
  if (!result.deduplicated) await logAction(deps.admin, session.id, 'lead_submitted')

  // Same rule as the questionnaire route: deliver this lead's event after the
  // response, only with marketing consent, and only for a lead this request
  // actually created. The event row was written by the database trigger; a
  // deduplicated submission has nothing new to send.
  if (result.consentMarketing && !result.deduplicated && session.mode === 'public') {
    deps.afterResponse(() => deliverLeadCreated(deps.admin, result.lead_id))
  }

  return json(
    {
      ok: true,
      event_id: result.event_id,
      deduplicated: result.deduplicated,
      // A visitor's browser has no use for our lead id. An operator testing
      // the flow does: it is how they find the row they just made.
      ...(session.mode === 'preview' ? { lead_id: result.lead_id } : {}),
    },
    result.deduplicated ? 200 : 201,
    origin,
  )
}

/**
 * POST event: something the visitor did that is not a message - clicked a
 * suggestion, opened the form, closed the chat.
 *
 * It is a name from a closed list (lib/assistant/transcript.ts) and nothing
 * else: no text, no element, no page data. Whether an enquiry was sent is not
 * taken from here; handleLead records that itself.
 */
export async function handleEvent(request: Request, deps: AssistantDeps): Promise<Response> {
  const origin = request.headers.get('origin')
  const ip = clientIp(request.headers)
  const tooMany = limited(`assistant-event:${ip}`, 60, 60, origin)
  if (tooMany) return tooMany

  const auth = await authorise(request, deps)
  if ('response' in auth) return auth.response
  const { session } = auth.context

  const perSession = limited(`assistant-event-rate:${session.id}`, 20, 60, origin)
  if (perSession) return perSession

  const body = await readJson(request)
  if (!body) return json({ ok: false, error: 'invalid_json' }, 400, origin)
  const action = sanitiseClientAction(body.name, body.from)
  if (!action) return json({ ok: false, error: 'invalid_input', field: 'name' }, 400, origin)

  await logAction(deps.admin, session.id, action.name, action.meta)
  return json({ ok: true }, 200, origin)
}
