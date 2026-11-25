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
 * no dependencies. The Anthropic request follows the Messages API as it stood
 * when this was written: no sampling parameters (they are rejected on current
 * models), thinking left to the model's default, and the stop reason checked
 * before the content is read.
 */

export interface AiMessage { role: 'user' | 'assistant'; content: string }

export interface AiRequest {
  system: string
  messages: AiMessage[]
  maxTokens: number
  /** Ask for a single JSON object as the whole answer. */
  json?: boolean
}

export interface AiResult { text: string; tokensIn: number; tokensOut: number; truncated?: boolean }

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

/** Generous, because a model that reasons before answering can take a while; bounded, because a person is waiting. */
const TIMEOUT_MS = 120_000

function fromStatus(status: number): AiError {
  if (status === 401 || status === 403) return new AiError('auth', `The AI provider rejected the key (HTTP ${status}).`)
  if (status === 429) return new AiError('rate_limit', 'The AI provider is rate limiting requests (HTTP 429).', true)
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
/** The current default at the time of writing. An operator overrides it with MARKETING_AI_MODEL. */
export const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-5-5'

/**
 * Models on which a safety classifier can decline a request, and which accept
 * the server-side fallback that re-runs it on another model in the same call.
 * Sent only for these, because MARKETING_AI_MODEL can name any model and one
 * outside this list may not accept the parameter.
 */
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1'])
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic'
  readonly model: string
  constructor(private readonly options: ProviderOptions) {
    this.model = options.model
  }

  async complete(request: AiRequest): Promise<AiResult> {
    const fallback = FALLBACK_MODELS.has(this.model)
    const json = await post(
      this.options.fetchImpl ?? fetch,
      ANTHROPIC_ENDPOINT,
      { 'x-api-key': this.options.apiKey, 'anthropic-version': ANTHROPIC_VERSION, ...(fallback ? { 'anthropic-beta': FALLBACK_BETA } : {}) },
      {
        model: this.model,
        max_tokens: request.maxTokens,
        system: request.json ? request.system + JSON_ONLY : request.system,
        messages: request.messages,
        ...(fallback ? { fallbacks: 'default' } : {}),
      },
      this.options.sleep ?? realSleep,
      this.options.timeoutMs ?? TIMEOUT_MS,
    )
    // A decline is an HTTP 200 with this stop reason, so it has to be looked for before the content is.
    if (json.stop_reason === 'refusal') throw new AiError('refused', 'The model declined to answer this request.')
    const blocks = Array.isArray(json.content) ? json.content : null
    if (!blocks) throw new AiError('invalid_response', 'The AI provider answered without content.')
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
    }
  }
}

// ------------------------------------------------------------------ OpenAI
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
    return { text, tokensIn: Number(usage.prompt_tokens ?? 0) || 0, tokensOut: Number(usage.completion_tokens ?? 0) || 0, truncated: choice.finish_reason === 'length' }
  }
}

// -------------------------------------------------------------- environment
export type AiEnv = Record<string, string | undefined>

export interface AiStatus {
  on: boolean
  provider: 'anthropic' | 'openai'
  model: string | null
  /** What to set, in order, when it is off. Variable names only. */
  missing: string[]
  reason: string
}

/** What the environment says, without building anything and without revealing a value. */
export function aiStatus(env: AiEnv = process.env): AiStatus {
  const chosen = (env.MARKETING_AI_PROVIDER ?? '').trim().toLowerCase()
  const provider = chosen === 'openai' ? 'openai' : 'anthropic'
  const keyName = provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'
  // OpenAI has no default here, as in the patient assistant: its model, and its price, are chosen on purpose.
  const model = env.MARKETING_AI_MODEL?.trim() || (provider === 'anthropic' ? ANTHROPIC_DEFAULT_MODEL : null)
  const missing: string[] = []
  if (chosen && chosen !== 'anthropic' && chosen !== 'openai') {
    return { on: false, provider, model, missing: ['MARKETING_AI_PROVIDER'], reason: 'MARKETING_AI_PROVIDER must be "anthropic" or "openai".' }
  }
  if (env.MARKETING_AI_ENABLED !== 'true') missing.push('MARKETING_AI_ENABLED')
  if (!env[keyName]?.trim()) missing.push(keyName)
  if (!model) missing.push('MARKETING_AI_MODEL')
  const reason = missing.length
    ? `AI is off. To switch it on: ${missing.map((m) => (m === 'MARKETING_AI_ENABLED' ? 'set MARKETING_AI_ENABLED to exactly "true"' : `set ${m}`)).join('; ')}.`
    : `AI is on (${provider}, ${model}).`
  return { on: missing.length === 0, provider, model, missing, reason }
}

/** The configured provider, or null. Null is the default: nothing is sent to a model unless every switch is set. */
export function aiFromEnv(env: AiEnv = process.env): AiProvider | null {
  const status = aiStatus(env)
  if (!status.on || !status.model) return null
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
