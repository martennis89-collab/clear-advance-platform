/**
 * Text generation for the Marketing OS, behind one small interface.
 *
 * The strategist knows nothing about a vendor. It hands over a system prompt
 * and messages and gets text and token counts back, or an error with a kind it
 * can act on. That is what lets the tests run with no key and no spend, and
 * what lets the provider change without touching the strategist.
 *
 * Off unless switched on: MARKETING_AI_ENABLED must be exactly "true" AND the
 * chosen provider must have a key. Keys are read here, on the server, and are
 * never logged, stored or put into an error. A provider's error body is never
 * read into a message either: it can echo the prompt back.
 *
 * Plain fetch, as lib/assistant/provider.ts does, because this repository adds
 * no dependencies. The Anthropic request follows the Messages API as the
 * claude-api reference describes it on 26 November 2026: API version
 * 2026-10-21 (which rejects sampling parameters, so none are sent), thinking
 * left to the model's adaptive default, effort stated rather than assumed,
 * the documented server-side refusal fallback on the models that accept it,
 * and the stop reason checked before the content is read.
 */

export interface AiMessage { role: 'user' | 'assistant'; content: string }

export interface AiRequest {
  system: string
  messages: AiMessage[]
  maxTokens: number
  /** Ask for a single JSON object as the whole answer. */
  json?: boolean
}

export interface AiResult {
  text: string
  tokensIn: number
  tokensOut: number
  truncated?: boolean
  /** The model that actually answered, when the provider says (a refusal fallback can change it). */
  servedModel?: string
}

export interface AiProvider {
  readonly name: string
  readonly model: string
  complete(request: AiRequest): Promise<AiResult>
}

export type AiErrorKind = 'auth' | 'rate_limit' | 'timeout' | 'network' | 'refused' | 'bad_request' | 'server' | 'invalid_response'

export class AiError extends Error {
  constructor(readonly kind: AiErrorKind, message: string, readonly retryable = false) {
    super(message)
    this.name = 'AiError'
  }
}

/** What a person can do about each kind of failure. Shown beside the records answer that replaced the model's. */
export const AI_ERROR_HELP: Record<AiErrorKind | 'unknown', string> = {
  auth: 'The provider rejected the API key. Check the key set in the deployment environment.',
  rate_limit: 'The provider is limiting requests. Wait a minute and ask again.',
  timeout: 'The provider took too long to answer. Ask a narrower question (name one client) or try again.',
  network: 'The provider could not be reached. Try again; if it persists, check the deployment\'s outbound network.',
  refused: 'The model declined this request. Rephrase the question.',
  bad_request: 'The provider refused the request. Check the model name (MARKETING_AI_MODEL, or the override on this page).',
  server: 'The provider had an internal error. Try again in a few minutes.',
  invalid_response: 'The provider answered with something that could not be read. Try again.',
  unknown: 'The AI call failed for a reason that was not recognised. Try again.',
}

/**
 * Generous, because a model that reasons before answering can take a while;
 * bounded, because a person is waiting. A timeout is not retried: doubling a
 * two-minute wait is worse than answering from records at once.
 */
const TIMEOUT_MS = 120_000

function fromStatus(status: number): AiError {
  if (status === 401 || status === 403) return new AiError('auth', `The AI provider rejected the key (HTTP ${status}).`)
  if (status === 429) return new AiError('rate_limit', 'The AI provider is rate limiting requests (HTTP 429).', true)
  // 408 and 409 are the transient client-side codes the official SDKs retry too; 529 is "overloaded".
  if (status === 408 || status === 409) return new AiError('server', `The AI provider asked for the request to be repeated (HTTP ${status}).`, true)
  if (status >= 500) return new AiError('server', `The AI provider had a server error (HTTP ${status}).`, true)
  return new AiError('bad_request', `The AI provider refused the request (HTTP ${status}). Check the model name.`)
}

/** One POST, retried once when the failure is the kind a second attempt can fix. */
async function post(fetchImpl: typeof fetch, url: string, headers: Record<string, string>, body: unknown, sleep: (ms: number) => Promise<void>, timeoutMs: number): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    try {
      let res: Response
      try {
        res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
      } catch (err) {
        const name = err instanceof Error ? err.name : ''
        throw name === 'TimeoutError' || name === 'AbortError'
          ? new AiError('timeout', `The AI provider did not answer within ${Math.round(timeoutMs / 1000)} seconds.`)
          : new AiError('network', 'The AI provider could not be reached.', true)
      }
      if (!res.ok) throw fromStatus(res.status)
      let json: unknown
      try {
        json = await res.json()
      } catch {
        throw new AiError('invalid_response', 'The AI provider answered with something that is not JSON.')
      }
      if (!json || typeof json !== 'object') throw new AiError('invalid_response', 'The AI provider answered with an unexpected shape.')
      return json as Record<string, unknown>
    } catch (err) {
      const error = err instanceof AiError ? err : new AiError('network', 'The AI request failed.')
      if (!error.retryable || attempt >= 1) throw error
      await sleep(1500)
    }
  }
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const JSON_ONLY = '\n\nRespond with a single JSON object and nothing else.'

interface ProviderOptions { apiKey: string; model: string; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; timeoutMs?: number }

// --------------------------------------------------------------- Anthropic
export const ANTHROPIC_ENDPOINT = 'https://api.anthropic.com/v1/messages'
export const ANTHROPIC_VERSION = '2026-10-21'
/** The default named by the claude-api reference on 26 November 2026. An operator overrides it with MARKETING_AI_MODEL or the admin override. */
export const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-5-5'

/**
 * Models for which the claude-api reference documents the server-side refusal
 * fallback (`fallbacks: "default"` under the `server-side-fallback-2026-07-01`
 * beta) and the five effort levels. A model outside this list gets neither,
 * because MARKETING_AI_MODEL can name any model and an older one may reject
 * the fields with a 400.
 */
export const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1'])
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic'
  readonly model: string
  constructor(private readonly options: ProviderOptions) {
    this.model = options.model
  }

  async complete(request: AiRequest): Promise<AiResult> {
    const known = FALLBACK_MODELS.has(this.model)
    const json = await post(
      this.options.fetchImpl ?? fetch,
      ANTHROPIC_ENDPOINT,
      { 'x-api-key': this.options.apiKey, 'anthropic-version': ANTHROPIC_VERSION, ...(known ? { 'anthropic-beta': FALLBACK_BETA } : {}) },
      {
        model: this.model,
        max_tokens: request.maxTokens,
        system: request.json ? request.system + JSON_ONLY : request.system,
        messages: request.messages,
        // Stated, not assumed: the default differs between models (medium on Opus 5.5, high on Sonnet 5.5). Medium is enough for an answer over a page of records.
        ...(known ? { output_config: { effort: 'medium' }, fallbacks: 'default' } : {}),
      },
      this.options.sleep ?? realSleep,
      this.options.timeoutMs ?? TIMEOUT_MS,
    )
    // A decline is an HTTP 200 with this stop reason, so it has to be looked for before the content is.
    if (json.stop_reason === 'refusal') throw new AiError('refused', 'The model declined to answer this request.')
    const blocks = Array.isArray(json.content) ? json.content : null
    if (!blocks) throw new AiError('invalid_response', 'The AI provider answered without content.')
    // Thinking and fallback blocks carry no answer text; only text blocks are read.
    const text = blocks
      .filter((b): b is { type: 'text'; text: string } => Boolean(b) && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
      .map((b) => b.text)
      .join('')
      .trim()
    if (!text) throw new AiError('invalid_response', json.stop_reason === 'max_tokens' ? 'The model ran out of room before answering.' : 'The model returned no text.')
    const usage = (json.usage && typeof json.usage === 'object' ? json.usage : {}) as Record<string, unknown>
    const n = (key: string) => Number(usage[key] ?? 0) || 0
    return {
      text,
      // Cached and newly cached input are input all the same, for anyone counting.
      tokensIn: n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens'),
      tokensOut: n('output_tokens'),
      truncated: json.stop_reason === 'max_tokens',
      servedModel: typeof json.model === 'string' ? json.model : undefined,
    }
  }
}

// ------------------------------------------------------------------ OpenAI
// Kept as the optional second provider. Its request shape follows the Chat
// Completions API as lib/assistant/provider.ts uses it; it was not re-checked
// against OpenAI's current documentation in this build, and the status says so.
export const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions'

export class OpenAIProvider implements AiProvider {
  readonly name = 'openai'
  readonly model: string
  constructor(private readonly options: ProviderOptions) {
    this.model = options.model
  }

  async complete(request: AiRequest): Promise<AiResult> {
    const json = await post(
      this.options.fetchImpl ?? fetch,
      OPENAI_ENDPOINT,
      { Authorization: `Bearer ${this.options.apiKey}` },
      {
        model: this.model,
        messages: [{ role: 'system', content: request.json ? request.system + JSON_ONLY : request.system }, ...request.messages],
        max_completion_tokens: request.maxTokens,
        ...(request.json ? { response_format: { type: 'json_object' } } : {}),
        // Not kept by the provider for later retrieval, as the patient assistant asks too.
        store: false,
      },
      this.options.sleep ?? realSleep,
      this.options.timeoutMs ?? TIMEOUT_MS,
    )
    const choice = (Array.isArray(json.choices) ? json.choices[0] : null) as { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string } | null
    if (!choice?.message) throw new AiError('invalid_response', 'The AI provider answered without a message.')
    if (choice.message.refusal) throw new AiError('refused', 'The model declined to answer this request.')
    const text = (choice.message.content ?? '').trim()
    if (!text) throw new AiError('invalid_response', choice.finish_reason === 'length' ? 'The model ran out of room before answering.' : 'The model returned no text.')
    const usage = (json.usage && typeof json.usage === 'object' ? json.usage : {}) as Record<string, unknown>
    return { text, tokensIn: Number(usage.prompt_tokens ?? 0) || 0, tokensOut: Number(usage.completion_tokens ?? 0) || 0, truncated: choice.finish_reason === 'length', servedModel: typeof json.model === 'string' ? json.model : undefined }
  }
}

// ---------------------------------------------------------- test adapter
export const FIXTURE_LABEL = 'Test adapter - not a real model'
export const FIXTURE_ACK = 'not-live'

/**
 * A provider that is not a model, for exercising the page end to end in a
 * browser without a key or spend. It reads the records it is handed and
 * answers by rule, so the same records give the same answer, and it proposes
 * drafts chosen by words in the question so that every draft type can be
 * created, refused and validated through the real screens.
 *
 * It can only be selected by four settings together, one of which is an
 * acknowledgement nobody would type by accident, and never on a production
 * deployment (see `aiStatus`).
 */
export class FixtureAiProvider implements AiProvider {
  readonly name = 'fixture'
  readonly model = 'fixture-v1'
  async complete(request: AiRequest): Promise<AiResult> {
    const last = request.messages.at(-1)?.content ?? ''
    const text = fixtureClassification(last) ?? fixtureAnswer(last)
    return { text, tokensIn: Math.ceil(last.length / 4), tokensOut: Math.ceil(text.length / 4), servedModel: this.model }
  }
}

interface FixtureBlock { tool: string; title: string; data: unknown; missing: string }

/** Read the records back out of the user message the strategist builds (see renderBlocks in context.ts). */
export function readRenderedBlocks(message: string): { question: string; blocks: FixtureBlock[] } {
  const question = /^Question: (.*)$/m.exec(message)?.[1]?.trim() ?? ''
  const blocks: FixtureBlock[] = []
  const parts = message.split(/^## /m).slice(1)
  for (const part of parts) {
    const header = /^(.*) \[([a-z_]+)\]\n/.exec(part)
    if (!header) continue
    let body = part.slice(header[0].length)
    const missingAt = body.search(/\nMissing: /)
    const missing = missingAt >= 0 ? body.slice(missingAt + 10).trim() : ''
    if (missingAt >= 0) body = body.slice(0, missingAt)
    body = body.replace(/^<untrusted_data[^>]*>\n?/, '').replace(/\n?<\/untrusted_data>\s*$/, '').trim()
    let data: unknown = null
    try { data = JSON.parse(body) } catch { data = null }
    blocks.push({ tool: header[2], title: header[1], data, missing })
  }
  return { question, blocks }
}

const CODE_KEYS = new Set(['code', 'concept', 'angle', 'client', 'treatment', 'brief'])

/** Every record code in a block's data, in the order met. Values only: a free-text field is never echoed. */
function codesIn(data: unknown, out: string[] = []): string[] {
  if (Array.isArray(data)) for (const d of data) codesIn(d, out)
  else if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data)) {
      if (CODE_KEYS.has(k) && typeof v === 'string' && /^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(v)) out.push(v)
      else if (typeof v === 'object') codesIn(v, out)
    }
  }
  return out
}

function firstOf<T>(blocks: FixtureBlock[], tool: string, pick: (data: Record<string, unknown>) => T | undefined): T | undefined {
  for (const b of blocks.filter((x) => x.tool === tool)) {
    const v = b.data && typeof b.data === 'object' ? pick(b.data as Record<string, unknown>) : undefined
    if (v !== undefined) return v
  }
  return undefined
}

/**
 * Reconciliation's "Suggest with AI" sends ad names and concept titles as JSON (aiRequestBody in
 * reconcile.ts) and reads back {"suggestions": [...]}. Without this the test adapter answered it like
 * the strategist and no suggestion could ever be shown. By rule: the concept title sharing the most
 * words of four letters or more with the ad name; each reason says it came from the test adapter.
 */
export function fixtureClassification(message: string): string | null {
  let body: unknown
  try { body = JSON.parse(message) } catch { return null }
  const { ads, concepts } = (body ?? {}) as { ads?: unknown; concepts?: unknown }
  if (!Array.isArray(ads) || !Array.isArray(concepts)) return null
  const words = (s: unknown) => new Set(String(s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4))
  const suggestions = ads.flatMap((a) => {
    const { ref, name } = (a ?? {}) as { ref?: unknown; name?: unknown }
    const own = words(name)
    let best: { code: string; title: string; shared: string[] } | null = null
    for (const c of concepts) {
      const { code, title } = (c ?? {}) as { code?: unknown; title?: unknown }
      if (typeof code !== 'string') continue
      const shared = [...words(title)].filter((w) => own.has(w))
      if (shared.length && (!best || shared.length > best.shared.length)) best = { code, title: String(title), shared }
    }
    return typeof ref === 'string' && best ? [{ ref, concept: best.code, reason: `${FIXTURE_LABEL}: the name shares "${best.shared.join('", "')}" with "${best.title}"` }] : []
  })
  return JSON.stringify({ suggestions })
}

export function fixtureAnswer(message: string): string {
  const { question, blocks } = readRenderedBlocks(message)
  const q = question.toLowerCase()
  const known = blocks.map((b) => {
    const codes = [...new Set(codesIn(b.data))].slice(0, 12)
    return `- ${b.title} [${b.tool}]: ${codes.length ? codes.join(', ') : 'no record codes'}`
  })
  const missing = blocks.filter((b) => b.missing).map((b) => `- ${b.missing}`)

  const clientCode = firstOf(blocks, 'client', (d) => (typeof d.code === 'string' ? d.code : undefined))
  const concepts = (firstOf(blocks, 'coverage', (d) => (Array.isArray(d.concepts) ? d.concepts : undefined)) ?? []) as { concept?: string; angle?: string; treatment?: string }[]
  const nextConcepts = (firstOf(blocks, 'produce_next', (d) => (Array.isArray(d.clients) ? d.clients : undefined)) ?? []) as { client?: string; concepts?: { concept?: string; angle?: string; treatment?: string }[] }[]
  const concept = concepts[0] ?? nextConcepts.flatMap((c) => c.concepts ?? [])[0]
  const client = clientCode ?? nextConcepts[0]?.client

  const drafts: Record<string, unknown>[] = []
  const has = (...words: string[]) => words.some((w) => q.includes(w))
  if (has('brief')) drafts.push({ type: 'creative_brief', title: `Brief for ${concept?.concept ?? 'a concept'}`, body: 'Test adapter draft: a brief for the first concept in the records.', client_code: client, concept_code: concept?.concept })
  if (has('hook')) drafts.push({ type: 'hooks', title: `Hooks for ${concept?.concept ?? 'a concept'}`, body: 'Test adapter draft.', concept_code: concept?.concept, hooks: ['Тестова кука едно.', 'Тестова кука две.'] })
  if (has('concept')) drafts.push({ type: 'concept', title: 'Test adapter concept', body: 'A concept proposed by the test adapter.', treatment_code: concept?.treatment, angle_code: concept?.angle, client_code: client })
  if (has('offer')) drafts.push({ type: 'offer', title: 'Test adapter offer', body: 'Безплатна консултация и план на лечение.', client_code: client })
  if (has('experiment', 'test ')) drafts.push({ type: 'experiment', title: `Observe ${concept?.concept ?? 'a concept'}`, body: 'Objective set by the test adapter.', hypothesis: 'Test adapter hypothesis.', client_code: client, concept_code: concept?.concept, category: 'concept' })
  if (has('week', 'plan')) drafts.push({ type: 'weekly_plan', title: 'Production plan for the coming week', body: 'Test adapter plan.', client_code: client, items: ['Review creatives awaiting approval', 'Brief the next untested concept', 'Evaluate experiments past their review date'] })
  if (has('report')) drafts.push({ type: 'client_report', title: 'Report draft', body: 'Test adapter report request.', client_code: client, period: 'last_month' })
  if (has('invalid')) drafts.push({ type: 'experiment', title: 'Draft naming a client that does not exist', body: 'Shows the refusal.', client_code: 'NOSUCHCLIENT' })
  if (has('task') || !drafts.length) drafts.push({ type: 'task', title: 'Follow up on the strategist answer', body: 'Test adapter task.', client_code: client })

  return [
    `${FIXTURE_LABEL}. This answer was produced by rule from the records below, to test the screens.`,
    `What is known\n${known.length ? known.join('\n') : '- No records were supplied.'}`,
    'What is inferred\n- Nothing: the test adapter does not reason.',
    'What is recommended and why\n- Exercise the drafts below; each is created only when a person presses its button.',
    `What information is missing\n${missing.length ? missing.join('\n') : '- Nothing was flagged as missing.'}`,
    '```json\n' + JSON.stringify({ drafts: drafts.slice(0, 5) }) + '\n```',
  ].join('\n\n')
}

// -------------------------------------------------------------- environment
export type AiEnv = Record<string, string | undefined>
export type ProviderName = 'anthropic' | 'openai' | 'fixture'

export interface AiStatus {
  on: boolean
  provider: ProviderName
  model: string | null
  /** Where the model name came from. */
  modelSource: 'override' | 'env' | 'default' | 'none'
  /** False when the adapter's request shape was not re-checked against the provider's current documentation. */
  verified: boolean
  /** True for the test adapter: no real model answers. */
  fixture: boolean
  /** What to set, in order, when it is off. Variable names only. */
  missing: string[]
  reason: string
}

/**
 * A model name, as an operator may type one. Conservative on purpose: letters,
 * digits, dots, dashes and underscores, starting with a letter. It reaches a
 * request body and nothing else, but it is still checked.
 */
export const MODEL_PATTERN = /^[a-z][a-z0-9._-]{1,63}$/
export const validModel = (value: unknown): string | null => {
  const s = typeof value === 'string' ? value.trim() : ''
  return MODEL_PATTERN.test(s) ? s : null
}

/** Whether the test adapter may be chosen here. Not by NODE_ENV: local QA runs `next start`, which is production to Node. */
export function fixtureAllowed(env: AiEnv): boolean {
  return env.MARKETING_AI_PROVIDER?.trim().toLowerCase() === 'fixture'
    && env.MARKETING_AI_ENABLED === 'true'
    && env.VERCEL_ENV !== 'production'
    && env.MARKETING_FIXTURES_ACK === FIXTURE_ACK
}

/**
 * What the environment (and the admin's model override, if any) says, without
 * building anything and without revealing a value.
 */
export function aiStatus(env: AiEnv = process.env, override?: string | null): AiStatus {
  const chosen = (env.MARKETING_AI_PROVIDER ?? '').trim().toLowerCase()
  if (chosen === 'fixture') {
    const missing: string[] = []
    if (env.MARKETING_AI_ENABLED !== 'true') missing.push('MARKETING_AI_ENABLED')
    if (env.MARKETING_FIXTURES_ACK !== FIXTURE_ACK) missing.push('MARKETING_FIXTURES_ACK')
    if (env.VERCEL_ENV === 'production') {
      return { on: false, provider: 'fixture', model: null, modelSource: 'none', verified: true, fixture: true, missing: ['MARKETING_AI_PROVIDER'], reason: 'The test adapter is never available on a production deployment. AI is off.' }
    }
    const on = fixtureAllowed(env)
    return {
      on, provider: 'fixture', model: on ? 'fixture-v1' : null, modelSource: on ? 'default' : 'none', verified: true, fixture: true, missing,
      reason: on
        ? `${FIXTURE_LABEL}: answers are produced by rule from the records, for testing the screens.`
        : `The test adapter is selected but not enabled. Set ${missing.map((m) => (m === 'MARKETING_FIXTURES_ACK' ? `MARKETING_FIXTURES_ACK to exactly "${FIXTURE_ACK}"` : 'MARKETING_AI_ENABLED to exactly "true"')).join(' and ')}.`,
    }
  }
  const provider: ProviderName = chosen === 'openai' ? 'openai' : 'anthropic'
  const keyName = provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'
  const fromOverride = validModel(override)
  const fromEnv = validModel(env.MARKETING_AI_MODEL)
  // OpenAI has no default here, as in the patient assistant: its model, and its price, are chosen on purpose.
  const model = fromOverride ?? fromEnv ?? (provider === 'anthropic' ? ANTHROPIC_DEFAULT_MODEL : null)
  const modelSource: AiStatus['modelSource'] = fromOverride ? 'override' : fromEnv ? 'env' : model ? 'default' : 'none'
  const verified = provider === 'anthropic'
  const base = { provider, model, modelSource, verified, fixture: false }
  if (chosen && chosen !== 'anthropic' && chosen !== 'openai') {
    return { ...base, on: false, missing: ['MARKETING_AI_PROVIDER'], reason: 'MARKETING_AI_PROVIDER must be "anthropic" or "openai".' }
  }
  const missing: string[] = []
  if (env.MARKETING_AI_ENABLED !== 'true') missing.push('MARKETING_AI_ENABLED')
  if (!env[keyName]?.trim()) missing.push(keyName)
  if (!model) missing.push('MARKETING_AI_MODEL')
  const unverified = verified ? '' : ' The OpenAI adapter is unverified: its request shape was not re-checked against OpenAI\'s current documentation.'
  const reason = missing.length
    ? `AI is off. To switch it on: ${missing.map((m) => (m === 'MARKETING_AI_ENABLED' ? 'set MARKETING_AI_ENABLED to exactly "true"' : `set ${m}`)).join('; ')}.${unverified}`
    : `AI is on (${provider}, ${model}${modelSource === 'override' ? ', set on the strategist page' : ''}).${unverified}`
  return { ...base, on: missing.length === 0, missing, reason }
}

/** The configured provider, or null. Null is the default: nothing is sent to a model unless every switch is set. */
export function aiFromEnv(env: AiEnv = process.env, override?: string | null): AiProvider | null {
  const status = aiStatus(env, override)
  if (!status.on || !status.model) return null
  if (status.provider === 'fixture') return fixtureAllowed(env) ? new FixtureAiProvider() : null
  return status.provider === 'openai'
    ? new OpenAIProvider({ apiKey: env.OPENAI_API_KEY!.trim(), model: status.model })
    : new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY!.trim(), model: status.model })
}

/** Stands where a model would in tests. Answers from a script and records exactly what it was sent. */
export class FakeAiProvider implements AiProvider {
  readonly name = 'fake'
  readonly model = 'fake-model'
  calls: AiRequest[] = []
  constructor(private readonly reply: string | ((request: AiRequest) => string) = 'What is known\n- nothing\n', private readonly failWith: AiError | null = null) {}
  async complete(request: AiRequest): Promise<AiResult> {
    this.calls.push(request)
    if (this.failWith) throw this.failWith
    const text = typeof this.reply === 'function' ? this.reply(request) : this.reply
    return { text, tokensIn: 100, tokensOut: 20 }
  }
}
