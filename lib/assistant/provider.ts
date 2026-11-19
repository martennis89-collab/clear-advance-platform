import { SUMMARY_SCHEMA, TURN_SCHEMA } from '@/lib/assistant/prompt'

/**
 * The model behind the assistant, behind one small interface.
 *
 * The engine knows nothing about OpenAI. It hands over a system prompt and a
 * bounded history, and gets back a parsed turn or an exception. That is what
 * lets the tests and the internal demo run with no key and no spend, and what
 * would let the provider change without touching the engine.
 *
 * The API key is read here and nowhere else, on the server only.
 */

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ProviderTurn {
  reply: string
  intent: 'question' | 'consultation_request' | 'urgent' | 'off_topic'
  offer_consultation: boolean
  knowledge_gap: boolean
  signals: Record<string, unknown>
  tokensIn: number
  tokensOut: number
}

export interface ProviderSummary {
  summary: string
  tokensIn: number
  tokensOut: number
}

export interface TurnRequest {
  system: string
  messages: ChatMessage[]
  model: string | null
}

export interface AssistantProvider {
  readonly name: string
  turn(request: TurnRequest): Promise<ProviderTurn>
  summarise(request: TurnRequest): Promise<ProviderSummary>
}

export class ProviderError extends Error {}

const ENDPOINT = 'https://api.openai.com/v1/chat/completions'

/** Long enough for a slow answer, short enough that a visitor is not left staring. */
const TURN_TIMEOUT_MS = 25000
const SUMMARY_TIMEOUT_MS = 10000

export class OpenAIProvider implements AssistantProvider {
  readonly name = 'openai'
  private readonly apiKey: string
  private readonly defaultModel: string
  private readonly fetchImpl: typeof fetch

  constructor(options: { apiKey: string; defaultModel: string; fetchImpl?: typeof fetch }) {
    this.apiKey = options.apiKey
    this.defaultModel = options.defaultModel
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  private async complete(
    request: TurnRequest,
    schema: unknown,
    maxTokens: number,
    timeoutMs: number,
  ): Promise<{ parsed: Record<string, unknown>; tokensIn: number; tokensOut: number }> {
    let res: Response
    try {
      res = await this.fetchImpl(ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: request.model ?? this.defaultModel,
          messages: [{ role: 'system', content: request.system }, ...request.messages],
          response_format: { type: 'json_schema', json_schema: schema },
          max_completion_tokens: maxTokens,
          // Conversations are not kept by the provider for later retrieval.
          store: false,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      throw new ProviderError(`request failed: ${err instanceof Error ? err.name : 'unknown'}`)
    }
    // The status is enough to act on. The body can echo the prompt back, and
    // the prompt contains what a visitor typed, so it is never logged.
    if (!res.ok) throw new ProviderError(`provider responded ${res.status}`)

    let json: {
      choices?: Array<{ message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    try {
      json = await res.json()
    } catch {
      throw new ProviderError('provider returned non-JSON')
    }
    const choice = json.choices?.[0]
    if (!choice?.message || choice.message.refusal) throw new ProviderError('provider refused')
    if (choice.finish_reason === 'length') throw new ProviderError('provider output truncated')
    let parsed: unknown
    try {
      parsed = JSON.parse(choice.message.content ?? '')
    } catch {
      throw new ProviderError('provider output was not valid JSON')
    }
    if (!parsed || typeof parsed !== 'object') throw new ProviderError('provider output was not an object')
    return {
      parsed: parsed as Record<string, unknown>,
      tokensIn: Number(json.usage?.prompt_tokens ?? 0) || 0,
      tokensOut: Number(json.usage?.completion_tokens ?? 0) || 0,
    }
  }

  async turn(request: TurnRequest): Promise<ProviderTurn> {
    const { parsed, tokensIn, tokensOut } = await this.complete(request, TURN_SCHEMA, 1500, TURN_TIMEOUT_MS)
    const intents = ['question', 'consultation_request', 'urgent', 'off_topic'] as const
    const intent = intents.find((value) => value === parsed.intent)
    if (typeof parsed.reply !== 'string' || parsed.reply.trim().length === 0 || !intent) {
      throw new ProviderError('provider output did not match the schema')
    }
    return {
      reply: parsed.reply,
      intent,
      offer_consultation: parsed.offer_consultation === true,
      knowledge_gap: parsed.knowledge_gap === true,
      signals:
        parsed.signals && typeof parsed.signals === 'object'
          ? (parsed.signals as Record<string, unknown>)
          : {},
      tokensIn,
      tokensOut,
    }
  }

  async summarise(request: TurnRequest): Promise<ProviderSummary> {
    const { parsed, tokensIn, tokensOut } = await this.complete(
      request,
      SUMMARY_SCHEMA,
      800,
      SUMMARY_TIMEOUT_MS,
    )
    if (typeof parsed.summary !== 'string') throw new ProviderError('summary missing')
    return { summary: parsed.summary, tokensIn, tokensOut }
  }
}
