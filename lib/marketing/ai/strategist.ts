import { list, log, must, MarketingError, type Db } from '../service'
import { gatherContext, loadSystemPrompt, renderBlocks, type ContextBlock, type Gathered, type Ref } from './context'
import { checkDraft, createFromDraft, proposeDrafts, type CreateDeps, type Created, type DraftProposal, type DraftType } from './drafts'
import { AiError, validModel, type AiMessage, type AiProvider } from './provider'

export { proposeDrafts, type DraftProposal, type DraftType }

/**
 * The strategist: a question in, an answer with its sources out.
 *
 * Two ways to answer, and the page always says which was used:
 *
 *   with a model - the records are retrieved, handed to the provider with the
 *   system prompt, and the reply is stored with the records it was built from;
 *
 *   without one - the same records, printed under the same four headings by
 *   code, with next steps that follow from rules. No inference, no model call,
 *   and labelled as such. This is what the page does when AI is not
 *   configured, and what it falls back to when a call fails, so the screen is
 *   never empty for want of a key.
 *
 * The model cannot act. It may PROPOSE drafts in a JSON block at the end of
 * its reply (drafts.ts reads and checks them), and a person presses a button
 * per draft, which runs under their own permissions. There is no path from a
 * model's output to an advertisement, a budget, an approval or a message.
 */

export const MAX_QUESTION = 2000
/** Room for a model that reasons before it writes; a short answer simply uses less. */
const MAX_TOKENS = 16_000
const HISTORY_TURNS = 8

/** What is kept beside an assistant message, as the first entry of `refs`, so the page can say how the answer was made. */
export interface MessageMeta {
  kind: 'meta'
  mode: 'ai' | 'records'
  provider?: string
  model?: string
  /** True when the test adapter answered: no real model was involved. */
  fixture?: boolean
  /** Why a records answer was given although AI is configured: an AiError kind. */
  fallback?: string
  drafts?: DraftProposal[]
  /** Draft index -> what a person created from it. */
  created?: Record<string, { kind: string; id: string; by: string; where?: string }>
}

export interface Answer { conversationId: string; text: string; refs: Ref[]; drafts: DraftProposal[]; mode: 'ai' | 'records'; messageId: string | null }

// ------------------------------------------------------- the no-AI answer
export const NO_AI_LABEL = 'Answered from records, without AI'

/** The four headings, filled by code from the retrieved blocks. Same input, same text. */
export function renderRecordsAnswer(gathered: Gathered, note?: string): string {
  const withFacts = gathered.blocks.filter((b) => b.lines.length)
  const known = withFacts.length
    ? withFacts.map((b) => `${b.title}\n${b.lines.map((l) => `- ${l.trim()}`).join('\n')}`).join('\n\n')
    : '- No records were found for this question.'
  const recommended = recommendations(gathered.blocks)
  const missing = gathered.blocks.flatMap((b) => b.missing)
  return [
    `${NO_AI_LABEL}.${note ? ` ${note}` : ''} These are the records that match the question, listed by code. Nothing below was written by a model.`,
    `What is known\n${known}`,
    'What is inferred\n- Nothing. Inference needs a person or a model; this answer lists records and the rules applied to them only.',
    `What is recommended and why\n${recommended.length ? recommended.map((r) => `- ${r}`).join('\n') : '- No rule-based recommendation applies to the records found.'}`,
    `What information is missing\n${missing.length ? [...new Set(missing)].map((m) => `- ${m}`).join('\n') : '- Nothing was flagged as missing by the records retrieved.'}`,
  ].join('\n\n')
}

/** Next steps that come from rules already in the system: each block's own, open opportunities and the configured thresholds. */
function recommendations(blocks: ContextBlock[]): string[] {
  const out: string[] = []
  for (const b of blocks) {
    if (b.next?.length) out.push(...b.next.map((n) => `${n} (rule: ${b.title.toLowerCase()})`))
    if (b.tool === 'opportunities') out.push(...b.lines.slice(0, 5).map((l) => `Open opportunity (rule-based): ${l}`))
    if (b.tool === 'performance') out.push(...b.lines.filter((l) => l.startsWith('Bottleneck')))
    if (b.tool === 'production' && b.lines.length > 1) out.push('Clear what is waiting first: creatives awaiting review and briefs with no creative are listed above.')
  }
  return [...new Set(out)].slice(0, 12)
}

export async function answerWithoutAi(db: Db, question: string, options: { userId?: string | null; today?: string; note?: string } = {}): Promise<{ text: string; refs: Ref[]; gathered: Gathered }> {
  const gathered = await gatherContext(db, question, options)
  return { text: renderRecordsAnswer(gathered, options.note), refs: gathered.refs, gathered }
}

// ----------------------------------------------------------- settings
/** The model an admin chose on the strategist page, or null. A value that is not a plausible model name is ignored. */
export async function loadModelOverride(db: Db): Promise<string | null> {
  // The column arrives with migration 0039; before it does, there is simply no override.
  const { data, error } = await db.from('mkt_settings').select('ai_model').eq('id', true).maybeSingle()
  if (error) return null
  return validModel((data as { ai_model?: unknown } | null)?.ai_model)
}

// ------------------------------------------------------------------- ask
interface StoredMessage { id: string; role: 'user' | 'assistant'; content: string; created_at: string }

async function store(db: Db, conversationId: string, userId: string, role: 'user' | 'assistant', content: string, refs: unknown[]): Promise<string | null> {
  const row = (await must(db.from('mkt_ai_messages').insert({ conversation_id: conversationId, user_id: userId, role, content, refs }).select().single(), 'message')) as { id: string } | null
  return row?.id ?? null
}

/**
 * Ask a question. `provider` null means "no AI": the answer is built from
 * records. A provider that fails also ends in a records answer, with the kind
 * of failure said, and the failed call is still written to the usage log.
 */
export async function ask(db: Db, provider: AiProvider | null, rawQuestion: string, conversationId: string, user: { id: string }, options: { today?: string } = {}): Promise<Answer> {
  const question = rawQuestion.trim()
  if (!question) throw new MarketingError('Ask a question.')
  if (question.length > MAX_QUESTION) throw new MarketingError(`Keep the question under ${MAX_QUESTION} characters.`)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(conversationId)) throw new MarketingError('That conversation does not exist.')

  const gathered = await gatherContext(db, question, { userId: user.id, today: options.today })
  await store(db, conversationId, user.id, 'user', question, [])

  if (!provider) {
    const text = renderRecordsAnswer(gathered)
    const meta: MessageMeta = { kind: 'meta', mode: 'records' }
    const messageId = await store(db, conversationId, user.id, 'assistant', text, [meta, ...gathered.refs])
    return { conversationId, text, refs: gathered.refs, drafts: [], mode: 'records', messageId }
  }

  const system = await loadSystemPrompt(db)
  // Earlier turns give the conversation its thread. Records are retrieved afresh for every question, never recalled from here.
  const earlier = ((await must(db.from('mkt_ai_messages').select('id, role, content, created_at').eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(HISTORY_TURNS * 2 + 1), 'history')) as StoredMessage[] | null) ?? []
  const history: AiMessage[] = earlier.reverse().slice(0, -1).map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }))
  while (history.length && history[0].role !== 'user') history.shift()
  const messages: AiMessage[] = [...history, { role: 'user', content: `Question: ${question}\n\nRecords:\n${renderBlocks(gathered.blocks)}` }]

  const fixture = provider.name === 'fixture'
  const usage = { purpose: 'strategist', provider: provider.name, model: provider.model, prompt_code: system.code, prompt_version: system.version }
  try {
    const result = await provider.complete({ system: system.text, messages, maxTokens: MAX_TOKENS })
    const { text, drafts } = proposeDrafts(result.text)
    const model = result.servedModel ?? provider.model
    const meta: MessageMeta = { kind: 'meta', mode: 'ai', provider: provider.name, model, drafts, ...(fixture ? { fixture: true } : {}) }
    const messageId = await store(db, conversationId, user.id, 'assistant', text, [meta, ...gathered.refs])
    await recordUsage(db, { ...usage, model, tokens_in: result.tokensIn, tokens_out: result.tokensOut, ok: true })
    // A recommendation is not an action, and the audit trail says which this was.
    await log(db, 'ai.answered', { type: 'ai_message', id: messageId ?? undefined, clientId: gathered.client?.id ?? null },
      { provider: provider.name, model, fixture, tokens_in: result.tokensIn, tokens_out: result.tokensOut, tools: gathered.tools, refs: gathered.refs.length, drafts_proposed: drafts.length }, 'ai')
    return { conversationId, text, refs: gathered.refs, drafts, mode: 'ai', messageId }
  } catch (err) {
    const kind = err instanceof AiError ? err.kind : 'unknown'
    await recordUsage(db, { ...usage, tokens_in: 0, tokens_out: 0, ok: false, error_code: kind })
    const text = renderRecordsAnswer(gathered, `The AI call failed (${kind.replaceAll('_', ' ')}).`)
    const meta: MessageMeta = { kind: 'meta', mode: 'records', fallback: kind }
    const messageId = await store(db, conversationId, user.id, 'assistant', text, [meta, ...gathered.refs])
    return { conversationId, text, refs: gathered.refs, drafts: [], mode: 'records', messageId }
  }
}

async function recordUsage(db: Db, row: Record<string, unknown>): Promise<void> {
  const { error } = await db.from('mkt_ai_usage').insert(row)
  // Usage that cannot be written must not lose the answer, but it must be noticed: it is how spend is seen.
  if (error) console.error('[marketing] ai usage not recorded', error.code)
}

/** Split a stored `refs` column back into how the answer was made and what it cites. */
export function readRefs(refs: unknown): { meta: MessageMeta | null; refs: Ref[] } {
  const items = Array.isArray(refs) ? refs : []
  const meta = (items.find((r) => r && typeof r === 'object' && (r as { kind?: unknown }).kind === 'meta') as MessageMeta | undefined) ?? null
  const rest = items.filter((r): r is Ref => Boolean(r) && typeof r === 'object' && (r as { kind?: unknown }).kind !== 'meta' && typeof (r as { id?: unknown }).id === 'string' && typeof (r as { label?: unknown }).label === 'string')
  return { meta, refs: rest }
}

// ---------------------------------------------------- creating a draft
/**
 * The person pressed "Create this draft" on draft `index` of an answer. Runs
 * as them: row level security returns the message only to its asker, and
 * every insert is checked against their role by the database. Pressing twice
 * returns what the first press made.
 */
export async function createDraftFromMessage(db: Db, messageId: string, index: number, user: { id: string }, deps: CreateDeps): Promise<{ created: Created; title: string; already: boolean }> {
  const message = (await must(db.from('mkt_ai_messages').select('id, role, refs').eq('id', messageId).maybeSingle(), 'message')) as { id: string; role: string; refs: unknown } | null
  const { meta } = readRefs(message?.refs)
  const draft = meta?.drafts?.[index]
  if (!message || message.role !== 'assistant' || !meta || !draft) throw new MarketingError('That draft does not exist.')

  const had = meta.created?.[String(index)]
  if (had) return { created: { kind: had.kind, id: had.id, where: had.where ?? '/marketing/strategist' }, title: draft.title, already: true }
  // A second guard, in case the first press created the record but could not mark the message.
  const earlier = await list<{ entity_type: string | null; entity_id: string | null; detail: Record<string, unknown> }>(db.from('mkt_activity').select('entity_type, entity_id, detail').eq('action', 'ai.draft_created').order('created_at', { ascending: false }).limit(500), 'activity')
  const logged = earlier.find((a) => a.detail?.message_id === messageId && Number(a.detail?.index) === index)
  if (logged?.entity_id) return { created: { kind: logged.entity_type ?? 'record', id: logged.entity_id, where: '/marketing/strategist' }, title: draft.title, already: true }

  const check = await checkDraft(db, draft)
  const created = await createFromDraft(db, draft, check, `ai-draft:${messageId}:${index}`, deps)
  const next: MessageMeta = { ...meta, created: { ...(meta.created ?? {}), [String(index)]: { kind: created.kind, id: created.id, by: user.id, where: created.where } } }
  const others = (Array.isArray(message.refs) ? message.refs : []).filter((r) => !(r && typeof r === 'object' && (r as { kind?: unknown }).kind === 'meta'))
  await must(db.from('mkt_ai_messages').update({ refs: [next, ...others] }).eq('id', messageId).select('id'), 'message')
  // actor_kind 'user': the model recommended, a person acted. The detail says where the idea came from, in codes.
  await log(db, 'ai.draft_created', { type: created.kind, id: created.id, clientId: check.resolved.client?.id ?? null }, {
    ai_draft: true, user_approved: true, draft_type: draft.type, message_id: messageId, index, count: created.count ?? 1,
    provider: meta.provider ?? null, model: meta.model ?? null, fixture: Boolean(meta.fixture), flags: check.flags.length,
  })
  return { created, title: draft.title, already: false }
}
