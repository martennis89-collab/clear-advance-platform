import type { SupabaseClient } from '@supabase/supabase-js'
import type { AssistantRow, AssistantSessionRow, PublicAssistantConfig } from '@/lib/assistant/config'
import { redactContact } from '@/lib/assistant/guard'
import { buildSummaryPrompt } from '@/lib/assistant/prompt'
import type { AssistantProvider, ChatMessage } from '@/lib/assistant/provider'
import {
  fallbackSummary,
  sanitiseSignals,
  signalsToQualification,
  type Signals,
} from '@/lib/assistant/signals'
import { createLead, type LeadOrganization } from '@/lib/leads/create'

/**
 * A conversation becomes an enquiry.
 *
 * This file does not create a lead. It turns what the assistant learned into
 * the same payload a questionnaire sends - contact details, consent, the
 * visitor's original attribution, a flat `qualification` map - and hands it to
 * lib/leads/create.ts, which is the only thing that does. From there the
 * enquiry is indistinguishable from any other except for `source = chatbot`.
 *
 * One conversation is one lead. The idempotency key is derived from the session
 * on the server, so a double tap, a retry after a timeout and a page refresh
 * all land on the same row and the same single conversion event.
 */

export type AssistantLeadResult =
  | { ok: true; lead_id: string; event_id: string; deduplicated: boolean; consentMarketing: boolean }
  | { ok: false; error: 'invalid_input'; field: string }
  | { ok: false; error: 'server_error' }

/** The page fires its pixel `Lead` with this id, so browser and server dedupe. */
export function sessionEventId(sessionId: string): string {
  return `chat-${sessionId}`
}

function str(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().slice(0, max)
  return trimmed.length > 0 ? trimmed : null
}

/** One or two sentences for the person who will ring. Never contact details. */
async function summarise(
  provider: AssistantProvider | null,
  args: {
    history: ChatMessage[]
    signals: Signals
    serviceLabel: string
    locale: 'bg' | 'en'
    model: string | null
  },
): Promise<{ summary: string; tokensIn: number; tokensOut: number }> {
  const fallback = fallbackSummary(args.signals, args.serviceLabel, args.locale)
  if (!provider || args.history.length === 0) return { summary: fallback, tokensIn: 0, tokensOut: 0 }
  try {
    const result = await provider.summarise({
      system: buildSummaryPrompt({ serviceLabel: args.serviceLabel, locale: args.locale }),
      messages: args.history,
      model: args.model,
    })
    const cleaned = redactContact(result.summary).replace(/\s+/g, ' ').trim().slice(0, 300)
    return {
      summary: cleaned.length >= 20 ? cleaned : fallback,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
    }
  } catch {
    // A lead is never held up waiting for a nicer sentence.
    return { summary: fallback, tokensIn: 0, tokensOut: 0 }
  }
}

export async function submitAssistantLead(
  deps: { admin: SupabaseClient; provider: AssistantProvider | null },
  context: {
    assistant: AssistantRow
    session: AssistantSessionRow
    organization: LeadOrganization
    config: PublicAssistantConfig
  },
  body: Record<string, unknown>,
  history: ChatMessage[],
): Promise<AssistantLeadResult> {
  const { admin, provider } = deps
  const { assistant, session, organization, config } = context
  const eventId = sessionEventId(session.id)

  // Already an enquiry: say so, create nothing, send nothing.
  if (session.lead_id) {
    return { ok: true, lead_id: session.lead_id, event_id: eventId, deduplicated: true, consentMarketing: false }
  }

  // The form's own rules. Name, phone and consent are checked by the shared
  // lead service exactly as for a questionnaire; these are the two fields a
  // clinic may additionally require.
  const email = str(body.email, 254)
  const city = str(body.city, 80)
  if (config.form.email === 'required' && !email) return { ok: false, error: 'invalid_input', field: 'email' }
  if (config.form.city === 'required' && (!city || city.length < 2)) {
    return { ok: false, error: 'invalid_input', field: 'city' }
  }

  const signals: Signals = sanitiseSignals(session.signals)
  // Sending the form is the clearest statement of intent there is.
  if (signals.readiness !== 'ready_to_start') signals.readiness = 'wants_consultation'

  const { summary, tokensIn, tokensOut } = await summarise(provider, {
    history,
    signals,
    serviceLabel: config.service_label,
    locale: assistant.locale,
    model: assistant.model,
  })

  const qualification: Record<string, string> = {
    ...signalsToQualification(signals, assistant.locale),
    chat_summary: summary,
    // Same convention as the questionnaires: says which intake produced these
    // answers. Hidden from the clinic's view, kept for us.
    quiz_source: `assistant_${assistant.service.replace(/[^a-z0-9]/g, '_')}_v1`,
  }
  if (city && config.form.city !== 'hidden') qualification.city = city

  const preview = session.mode === 'preview'
  const result = await createLead(admin, {
    organizationId: session.organization_id,
    organization,
    source: 'chatbot',
    // An operator trying the chat must never leave a row that looks like a
    // patient, nor a conversion that reaches an ad platform.
    forceTest: preview,
    body: {
      name: body.name,
      phone: body.phone,
      email: config.form.email === 'hidden' ? undefined : (email ?? undefined),
      consent_privacy: body.consent_privacy,
      consent_marketing: preview ? false : body.consent_marketing,
      event_id: eventId,
      landing_page: body.landing_page,
      referrer: body.referrer,
      // The visitor's original acquisition, exactly as the page captured it.
      // Using the chat does not change what brought them here.
      first_touch: body.first_touch,
      last_touch: body.last_touch,
      fbp: body.fbp,
      fbc: body.fbc,
      qualification,
    },
  })

  if (!result.ok) {
    if (result.kind === 'invalid_input') return { ok: false, error: 'invalid_input', field: result.field }
    return { ok: false, error: 'server_error' }
  }

  try {
    await admin.rpc('assistant_attach_lead', { p_session: session.id, p_lead: result.leadId })
    if (tokensIn + tokensOut > 0) {
      await admin.rpc('assistant_record_turn', {
        p_session: session.id,
        p_tokens_in: tokensIn,
        p_tokens_out: tokensOut,
        p_signals: signals,
        p_gap: false,
        p_cta: false,
      })
    }
  } catch (err) {
    // The lead exists and the clinic has been told. A missing pointer is a
    // bookkeeping problem, not the visitor's.
    console.error('[assistant] attach failed', err instanceof Error ? err.message : err)
  }

  return {
    ok: true,
    lead_id: result.leadId,
    event_id: eventId,
    deduplicated: result.deduplicated,
    consentMarketing: result.consentMarketing,
  }
}
