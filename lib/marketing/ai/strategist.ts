import { log, must, MarketingError, type Db } from '../service'
import { EXPERIMENT_CATEGORIES } from '../types'
import { gatherContext, loadSystemPrompt, renderBlocks, type ContextBlock, type Gathered, type Ref } from './context'
import { AiError, type AiMessage, type AiProvider } from './provider'

/**
 * The strategist: a question in, an answer with its sources out.
 *
 * Two ways to answer, and the page always says which was used:
 *
 *   with a model - the records are retrieved, handed to the provider with the
 *   system prompt, and the reply is stored with the records it was built from;
 *
 *   without one - the same records, printed under the same four headings by
 *   code. No inference, no model call, and labelled as such. This is what the
 *   page does when AI is not configured, and what it falls back to when a call
 *   fails, so the screen is never empty for want of a key.
 *
 * The model cannot act. It may PROPOSE drafts in a JSON block at the end of
 * its reply; `proposeDrafts` parses that block into a list, and a person
 * presses a button per draft, which runs an ordinary server action under their
 * own permissions. Nothing in this file creates a task, a concept or anything
 * else, and there is no path from a model's output to an advertisement, a
 * budget or a message.
 */

export const MAX_QUESTION = 2000
/** Room for a model that reasons before it writes; a short answer simply uses less. */
const MAX_TOKENS = 16_000
const HISTORY_TURNS = 8

export type DraftType = 'task' | 'concept' | 'experiment' | 'brief_note'
export interface DraftProposal {
  type: DraftType
  title: string
  body: string
  client_code?: string
  treatment_code?: string
  angle_code?: string
  brief_code?: string
  hypothesis?: string
  category?: string
}

/** What is kept beside an assistant message, as the first entry of `refs`, so the page can say how the answer was made. */
export interface MessageMeta {
  kind: 'meta'
  mode: 'ai' | 'records'
  provider?: string
  model?: string
  /** Why a records answer was given although AI is configured. */
  fallback?: string
  drafts?: DraftProposal[]
  /** Draft index -> what a person created from it. */
  created?: Record<string, { kind: string; id: string; by: string }>
}

export interface Answer { conversationId: string; text: string; refs: Ref[]; drafts: DraftProposal[]; mode: 'ai' | 'records'; messageId: string | null }

const DRAFT_TYPES: DraftType[] = ['task', 'concept', 'experiment', 'brief_note']
const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const code = (value: unknown): string | undefined => {
  const s = str(value, 40).toUpperCase()
  return /^[A-Z0-9_-]{2,40}$/.test(s) ? s : undefined
}

/**
 * Read the optional drafts block out of a model's reply. Returns the reply
 * without the block, and the drafts that are well formed. Anything malformed -
 * JSON that does not parse, a type that is not one of four, a draft with no
 * title - is dropped silently: a broken proposal is not an error worth showing,
 * and it is certainly not something to act on.
 */
export function proposeDrafts(reply: string): { text: string; drafts: DraftProposal[] } {
  const fenced = [...reply.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g)].filter((m) => /"drafts"\s*:/.test(m[1])).at(-1)
  let raw: string | null = fenced?.[1] ?? null
  let text = fenced ? (reply.slice(0, fenced.index) + reply.slice(fenced.index! + fenced[0].length)).trim() : reply.trim()
  if (!raw) {
    // Unfenced, at the very end of the reply.
    const start = reply.lastIndexOf('{"drafts"')
    if (start >= 0 && reply.trimEnd().endsWith('}')) {
      raw = reply.slice(start)
      text = reply.slice(0, start).trim()
    }
  }
  if (!raw) return { text: reply.trim(), drafts: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { text: reply.trim(), drafts: [] }
  }
  const list = parsed && typeof parsed === 'object' && Array.isArray((parsed as { drafts?: unknown }).drafts) ? (parsed as { drafts: unknown[] }).drafts : null
  if (!list) return { text: reply.trim(), drafts: [] }
  const drafts: DraftProposal[] = []
  for (const item of list.slice(0, 5)) {
    if (!item || typeof item !== 'object') continue
    const d = item as Record<string, unknown>
    const type = DRAFT_TYPES.find((t) => t === d.type)
    const title = str(d.title, 200)
    if (!type || !title) continue
    const category = str(d.category, 40)
    drafts.push({
      type, title, body: str(d.body, 2000),
      client_code: code(d.client_code), treatment_code: code(d.treatment_code), angle_code: code(d.angle_code), brief_code: code(d.brief_code),
      hypothesis: str(d.hypothesis, 600) || undefined,
      category: (EXPERIMENT_CATEGORIES as readonly string[]).includes(category) ? category : undefined,
    })
  }
  return { text: text || reply.trim(), drafts }
}

// ------------------------------------------------------- the no-AI answer
export const NO_AI_LABEL = 'Answered from records, without AI'

/** The four headings, filled by code from the retrieved blocks. Same input, same text. */
export function renderRecordsAnswer(gathered: Gathered, note?: string): string {
  const withFacts = gathered.blocks.filter((b) => b.lines.length)
  const known = withFacts.length
    ? withFacts.map((b) => `${b.title}\n${b.lines.map((l) => `- ${l}`).join('\n')}`).join('\n\n')
    : '- No records were found for this question.'
  const recommended = recommendations(gathered.blocks)
  const missing = gathered.blocks.flatMap((b) => b.missing)
  return [
    `${NO_AI_LABEL}.${note ? ` ${note}` : ''} These are the records that match the question, listed by code. Nothing below was written by a model.`,
    `What is known\n${known}`,
    'What is inferred\n- Nothing. Inference needs a person or a model; this answer lists records only.',
    `What is recommended and why\n${recommended.length ? recommended.map((r) => `- ${r}`).join('\n') : '- No rule-based recommendation applies to the records found.'}`,
    `What information is missing\n${missing.length ? [...new Set(missing)].map((m) => `- ${m}`).join('\n') : '- Nothing was flagged as missing by the records retrieved.'}`,
  ].join('\n\n')
}

/** Recommendations that come from rules already in the system: open opportunities and the configured bottleneck thresholds. */
function recommendations(blocks: ContextBlock[]): string[] {
  const out: string[] = []
  for (const b of blocks) {
    if (b.tool === 'opportunities') out.push(...b.lines.slice(0, 5).map((l) => `Open opportunity (rule-based): ${l}`))
    if (b.tool === 'performance') out.push(...b.lines.filter((l) => l.startsWith('Bottleneck')))
    if (b.tool === 'production' && b.lines.length > 1) out.push('Clear what is waiting first: creatives awaiting review and briefs with no creative are listed above.')
  }
  return out
}

export async function answerWithoutAi(db: Db, question: string, options: { userId?: string | null; today?: string; note?: string } = {}): Promise<{ text: string; refs: Ref[]; gathered: Gathered }> {
  const gathered = await gatherContext(db, question, options)
  return { text: renderRecordsAnswer(gathered, options.note), refs: gathered.refs, gathered }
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

  const usage = { purpose: 'strategist', provider: provider.name, model: provider.model, prompt_code: system.code, prompt_version: system.version }
  try {
    const result = await provider.complete({ system: system.text, messages, maxTokens: MAX_TOKENS })
    const { text, drafts } = proposeDrafts(result.text)
    const meta: MessageMeta = { kind: 'meta', mode: 'ai', provider: provider.name, model: provider.model, drafts }
    const messageId = await store(db, conversationId, user.id, 'assistant', text, [meta, ...gathered.refs])
    await recordUsage(db, { ...usage, tokens_in: result.tokensIn, tokens_out: result.tokensOut, ok: true })
    // A recommendation is not an action, and the audit trail says which this was.
    await log(db, 'ai.answered', { type: 'ai_message', id: messageId ?? undefined, clientId: gathered.client?.id ?? null },
      { provider: provider.name, model: provider.model, tokens_in: result.tokensIn, tokens_out: result.tokensOut, tools: gathered.tools, refs: gathered.refs.length, drafts_proposed: drafts.length }, 'ai')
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
