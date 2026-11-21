import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The record of a conversation: what was asked, what was answered, what the
 * visitor did.
 *
 * Kept so the platform operator can read a conversation the way the visitor had
 * it - to judge the answers, and to see what led up to an enquiry. The storage
 * rules (contact details removed first, 30 days, platform admins only) are in
 * supabase/migrations/0033_assistant_transcripts.sql.
 *
 * Two things hold everywhere in this file:
 *   - Text passed in here has ALREADY been through redactContact. This module
 *     does not see raw visitor input.
 *   - Recording never costs the visitor anything. A failed write is logged
 *     (without the text) and the conversation carries on.
 */

/** Everything an action row may be called. Mirrors the check constraint. */
export const ACTIONS = [
  'suggestion_clicked',
  'cta_clicked',
  'form_opened',
  'form_cancelled',
  'lead_submitted',
  'lead_failed',
  'closed',
] as const
export type AssistantAction = (typeof ACTIONS)[number]

/**
 * The actions a browser may report. The two about an enquiry's outcome are
 * missing on purpose: the server knows whether a lead was stored, so it writes
 * those itself and does not take a page's word for it.
 */
export const CLIENT_ACTIONS: readonly AssistantAction[] = [
  'suggestion_clicked',
  'cta_clicked',
  'form_opened',
  'form_cancelled',
  'closed',
]

export interface TurnMeta {
  /** The question could not be answered from approved knowledge. */
  gap: boolean
  /** The model was unavailable and the fixed fallback was sent. */
  degraded: boolean
  /** The reply offered a consultation. */
  offered: boolean
  intent?: string
}

export async function logTurn(
  admin: SupabaseClient,
  sessionId: string,
  turn: { question: string; answer: string; meta: TurnMeta },
): Promise<void> {
  try {
    const { error } = await admin.rpc('assistant_log_turn', {
      p_session: sessionId,
      p_question: turn.question,
      p_answer: turn.answer,
      p_meta: turn.meta,
    })
    if (error) throw new Error(error.code ?? 'unknown')
  } catch (err) {
    console.error('[assistant] transcript turn not recorded', {
      session: sessionId,
      reason: err instanceof Error ? err.message : 'unknown',
    })
  }
}

export async function logAction(
  admin: SupabaseClient,
  sessionId: string,
  name: AssistantAction,
  meta: Record<string, string> = {},
): Promise<void> {
  try {
    const { error } = await admin.rpc('assistant_log_action', {
      p_session: sessionId,
      p_name: name,
      p_meta: meta,
    })
    if (error) throw new Error(error.code ?? 'unknown')
  } catch (err) {
    console.error('[assistant] transcript action not recorded', {
      session: sessionId,
      name,
      reason: err instanceof Error ? err.message : 'unknown',
    })
  }
}

/** What a browser sent as an action, reduced to the closed list or nothing. */
export function sanitiseClientAction(
  value: unknown,
  from: unknown,
): { name: AssistantAction; meta: Record<string, string> } | null {
  if (typeof value !== 'string') return null
  const name = CLIENT_ACTIONS.find((action) => action === value)
  if (!name) return null
  // The only detail an action carries: which of the two consultation buttons.
  const meta: Record<string, string> = {}
  if (name === 'cta_clicked' && (from === 'footer' || from === 'conversation')) meta.from = from
  return { name, meta }
}
