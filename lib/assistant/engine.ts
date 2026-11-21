import type { SupabaseClient } from '@supabase/supabase-js'
import type { AssistantRow, AssistantSessionRow } from '@/lib/assistant/config'
import { MAX_MESSAGE_CHARS } from '@/lib/assistant/config'
import { FALLBACK_REPLY, GAP_REPLY, guardReply, redactContact } from '@/lib/assistant/guard'
import { loadKnowledge, renderKnowledge, selectKnowledge } from '@/lib/assistant/knowledge'
import { buildSystemPrompt } from '@/lib/assistant/prompt'
import {
  OpenAIProvider,
  type AssistantProvider,
  type ChatMessage,
} from '@/lib/assistant/provider'
import { ScriptedProvider } from '@/lib/assistant/scripted'
import { mergeSignals, sanitiseSignals, type Signals } from '@/lib/assistant/signals'
import { logTurn } from '@/lib/assistant/transcript'

/**
 * One turn of a conversation.
 *
 *   claim a message from the session's allowance (database, atomic)
 *     -> load the knowledge this session may see
 *     -> ask the model for a reply + a structured read of the visitor
 *     -> check the reply in code
 *     -> record tokens and signals
 *     -> record the turn itself (lib/assistant/transcript.ts)
 *
 * The question and the answer are stored, with phone numbers and e-mail
 * addresses removed from the question first, and are deleted with the session
 * after 30 days. The history that arrives with each request from the visitor's
 * browser is only context for the model: it is trimmed here and not stored
 * again.
 */

/** Turns of history sent to the model. Enough for context, bounded for cost. */
export const MAX_HISTORY_TURNS = 12
const MAX_HISTORY_CHARS = 1600

export interface TurnResult {
  ok: true
  reply: string
  /** Show the "request a consultation" button under this reply. */
  offer_consultation: boolean
  /** Open the contact form straight away: the visitor asked for it. */
  open_form: boolean
  urgent: boolean
  /** The model was unavailable; the reply is a fixed fallback. */
  degraded: boolean
}

export type TurnRefusal = {
  ok: false
  error: 'expired' | 'disabled' | 'message_budget' | 'token_budget' | 'not_found' | 'server_error'
}

/** Whatever a browser sent as "history", reduced to something safe to forward. */
export function sanitiseHistory(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return []
  const out: ChatMessage[] = []
  for (const item of value.slice(-MAX_HISTORY_TURNS)) {
    if (!item || typeof item !== 'object') continue
    const { role, content } = item as Record<string, unknown>
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') continue
    const trimmed = content.trim().slice(0, MAX_HISTORY_CHARS)
    if (trimmed) out.push({ role, content: redactContact(trimmed) })
  }
  return out
}

export function sanitiseMessage(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_MESSAGE_CHARS) return null
  return trimmed
}

/**
 * Which model backend to use.
 *
 * OpenAI when a key and a model are configured. Otherwise the scripted
 * stand-in - but never in production, where "no key" must mean "no assistant",
 * not "an assistant that answers by keyword".
 */
export function providerFromEnv(): AssistantProvider | null {
  const apiKey = process.env.OPENAI_API_KEY
  const model = process.env.ASSISTANT_OPENAI_MODEL
  const wanted = process.env.ASSISTANT_PROVIDER
  if (wanted !== 'scripted' && apiKey && model) {
    return new OpenAIProvider({ apiKey, defaultModel: model })
  }
  if (process.env.NODE_ENV === 'production') return null
  return new ScriptedProvider()
}

async function firstRow<T>(
  admin: SupabaseClient,
  name: string,
  args: Record<string, unknown>,
): Promise<T | null> {
  const { data, error } = await admin.rpc(name, args)
  if (error) throw new Error(`${name} failed: ${error.code ?? 'unknown'}`)
  return (Array.isArray(data) ? data[0] : data) ?? null
}

export async function runTurn(
  deps: { admin: SupabaseClient; provider: AssistantProvider | null },
  context: {
    assistant: AssistantRow
    session: AssistantSessionRow
    clinicName: string
    serviceLabel: string
  },
  input: { message: string; history: ChatMessage[] },
): Promise<TurnResult | TurnRefusal> {
  const { admin, provider } = deps
  const { assistant, session } = context
  const locale = assistant.locale

  // Spend the message before spending money. A refused turn costs nothing.
  const claim = await firstRow<{ o_ok: boolean; o_refused: string | null }>(
    admin,
    'assistant_claim_turn',
    { p_session: session.id },
  )
  if (!claim?.o_ok) {
    const reason = claim?.o_refused
    if (
      reason === 'expired' ||
      reason === 'disabled' ||
      reason === 'message_budget' ||
      reason === 'token_budget' ||
      reason === 'not_found'
    ) {
      return { ok: false, error: reason }
    }
    return { ok: false, error: 'server_error' }
  }

  const known: Signals = sanitiseSignals(session.signals)
  // Contact details never reach the model or the transcript. Someone who wants
  // to be called gives them in the form, where they go to the lead.
  const message = redactContact(input.message)
  const degraded = async (): Promise<TurnResult> => {
    await firstRow(admin, 'assistant_record_turn', {
      p_session: session.id,
      p_tokens_in: 0,
      p_tokens_out: 0,
      p_signals: known,
      p_gap: false,
      p_cta: true,
    }).catch(() => null)
    await logTurn(admin, session.id, {
      question: message,
      answer: FALLBACK_REPLY[locale],
      meta: { gap: false, degraded: true, offered: !session.lead_id },
    })
    // The form does not depend on the model. Whatever broke, the visitor can
    // still ask to be contacted.
    return {
      ok: true,
      reply: FALLBACK_REPLY[locale],
      offer_consultation: !session.lead_id,
      open_form: false,
      urgent: false,
      degraded: true,
    }
  }

  if (!provider) return degraded()

  let knowledgeText: string
  try {
    const entries = await loadKnowledge(admin, {
      organizationId: assistant.organization_id,
      service: assistant.service,
      locale,
      mode: session.mode,
    })
    knowledgeText = renderKnowledge(selectKnowledge(entries, input.message))
  } catch (err) {
    console.error('[assistant] knowledge failed', err instanceof Error ? err.message : err)
    return degraded()
  }

  let turn
  try {
    turn = await provider.turn({
      system: buildSystemPrompt({
        clinicName: context.clinicName,
        serviceLabel: context.serviceLabel,
        locale,
        knowledge: knowledgeText,
        signals: known,
        leadCaptured: Boolean(session.lead_id),
      }),
      messages: [...input.history, { role: 'user', content: message }],
      model: assistant.model,
    })
  } catch (err) {
    // The provider's own message, never the visitor's.
    console.error('[assistant] provider failed', {
      assistant: assistant.id,
      reason: err instanceof Error ? err.message : 'unknown',
    })
    return degraded()
  }

  const guarded = guardReply(turn.reply, knowledgeText, locale)
  // With nothing approved to draw on, no model-written sentence is trusted.
  const reply = knowledgeText.length === 0 && turn.intent === 'question' ? GAP_REPLY[locale] : guarded.reply
  const gap = turn.knowledge_gap || guarded.replaced || knowledgeText.length === 0
  const signals = mergeSignals(known, turn.signals)
  const wantsForm = turn.intent === 'consultation_request' && !session.lead_id
  const offer = !session.lead_id && turn.intent !== 'urgent' && (turn.offer_consultation || wantsForm || gap)

  try {
    await firstRow(admin, 'assistant_record_turn', {
      p_session: session.id,
      p_tokens_in: turn.tokensIn,
      p_tokens_out: turn.tokensOut,
      p_signals: signals,
      p_gap: gap,
      p_cta: offer,
    })
  } catch (err) {
    // Losing a counter must not cost the visitor their answer.
    console.error('[assistant] record failed', err instanceof Error ? err.message : err)
  }
  await logTurn(admin, session.id, {
    question: message,
    answer: reply,
    meta: { gap, degraded: false, offered: offer, intent: turn.intent },
  })

  return {
    ok: true,
    reply,
    offer_consultation: offer,
    open_form: wantsForm,
    urgent: turn.intent === 'urgent',
    degraded: false,
  }
}
