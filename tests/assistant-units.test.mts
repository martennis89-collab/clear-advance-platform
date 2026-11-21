import assert from 'node:assert/strict'
import test from 'node:test'
import { publicConfig, type AssistantRow } from '../lib/assistant/config.ts'
import { providerFromEnv } from '../lib/assistant/engine.ts'
import { guardReply, moneyAmounts, redactContact } from '../lib/assistant/guard.ts'
import { selectKnowledge, type KnowledgeEntry } from '../lib/assistant/knowledge.ts'
import { buildSystemPrompt, TURN_SCHEMA } from '../lib/assistant/prompt.ts'
import { OpenAIProvider, ProviderError } from '../lib/assistant/provider.ts'
import { signSessionToken, verifySessionToken } from '../lib/assistant/session.ts'
import {
  fallbackSummary,
  mergeSignals,
  sanitiseSignals,
  signalsToQualification,
} from '../lib/assistant/signals.ts'
import { INVISALIGN_BG } from '../lib/assistant/content/invisalign.bg.ts'
import { SNAP_DENTAL_CARE } from '../lib/assistant/content/snap-dental-care.ts'

process.env.ASSISTANT_SESSION_SECRET = 'unit-secret-unit-secret-unit-secret-0123456789'

// ------------------------------------------------------------------ signals

test('signals: only known keys and known values survive', () => {
  assert.deepEqual(
    sanitiseSignals({
      main_concern: 'crowding',
      motivation: 'unknown',
      timeline: 'tomorrow at noon',
      diagnosis: 'periodontitis',
      patient: 42,
    }),
    { main_concern: 'crowding' },
  )
  assert.deepEqual(sanitiseSignals('crowding'), {})
  assert.deepEqual(sanitiseSignals(null), {})
})

test('signals: later statements win, "unknown" never overwrites', () => {
  const merged = mergeSignals({ main_concern: 'crowding', timeline: 'later' }, { main_concern: 'unknown', timeline: 'asap' })
  assert.deepEqual(merged, { main_concern: 'crowding', timeline: 'asap' })
})

test('signals: the lead record gets readable labels and no absent answers', () => {
  assert.deepEqual(signalsToQualification({ patient: 'child', financing_interest: 'yes' }, 'bg'), {
    patient: 'Родител пита за дете',
    financing_interest: 'Да',
  })
  assert.deepEqual(signalsToQualification({}, 'bg'), {})
  assert.match(fallbackSummary({ main_concern: 'spacing' }, 'Invisalign', 'bg'), /Повод: Разстояния между зъбите\./)
  assert.ok(fallbackSummary({}, 'Invisalign', 'en').length <= 300)
})

// -------------------------------------------------------------------- guard

test('guard: contact details are removed, ordinary numbers are not', () => {
  assert.equal(redactContact('тел. 0888 123 456 или +359 (88) 812-3456'), 'тел. [phone] или [phone]')
  assert.equal(redactContact('пишете на Ivan.Petrov@example.bg моля'), 'пишете на [email] моля')
  assert.equal(redactContact('на 8 години, 20–22 часа, 2026 г.'), 'на 8 години, 20–22 часа, 2026 г.')
})

test('guard: money is recognised however it is written', () => {
  assert.deepEqual(moneyAmounts('4000 €, € 4 000, 4,000 евро, 3500 лв., EUR 4000, 250 лева'), [
    '4000', '4000', '4000', '3500', '4000', '250',
  ])
  assert.deepEqual(moneyAmounts('вноски при 0% лихва, 22 часа, 12 години'), [])
})

test('guard: a reply may only repeat amounts that are in its knowledge', () => {
  const knowledge = 'Цената е 4000 €.'
  assert.equal(guardReply('Цената е 4 000 евро.', knowledge, 'bg').replaced, false)
  assert.equal(guardReply('Около 150 евро на месец.', knowledge, 'bg').replaced, true)
  assert.equal(guardReply('It costs about EUR 3,900.', knowledge, 'en').replaced, true)
  assert.equal(guardReply('Зависи от плана.', '', 'bg').replaced, false)
  assert.ok(guardReply('а'.repeat(5000), '', 'bg').reply.length <= 1600)
})

// ------------------------------------------------------------------ session

test('session tokens: verify only what this server signed, until it expires', () => {
  const id = crypto.randomUUID()
  const token = signSessionToken(id, new Date(Date.now() + 60_000))
  assert.equal(verifySessionToken(token), id)
  assert.equal(verifySessionToken(token, Date.now() + 120_000), null)
  assert.equal(verifySessionToken(token.replace(id, crypto.randomUUID())), null)
  assert.equal(verifySessionToken('v1.not-a-uuid.9999999999.sig'), null)
  assert.equal(verifySessionToken(''), null)
  assert.equal(verifySessionToken('a'.repeat(500)), null)

  const saved = process.env.ASSISTANT_SESSION_SECRET
  process.env.ASSISTANT_SESSION_SECRET = 'short'
  assert.throws(() => signSessionToken(id, new Date()), /ASSISTANT_SESSION_SECRET/)
  process.env.ASSISTANT_SESSION_SECRET = saved
})

// ------------------------------------------------------------------- config

const ASSISTANT: AssistantRow = {
  id: 'a', organization_id: 'o', service: 'invisalign', public_id: 'ca_as_xxxxxxxxxxxxxxxxxxxx',
  enabled: true, allowed_origins: ['https://x.test'], locale: 'bg', config: {}, model: null,
  max_sessions_per_day: 150, max_messages_per_session: 24, max_tokens_per_day: 400000,
}

test('public config: sensible defaults, hostile values dropped, nothing internal exposed', () => {
  const plain = publicConfig(ASSISTANT, 'Клиника Тест')
  assert.match(plain.greeting, /виртуалният AI асистент на Клиника Тест/)
  assert.match(plain.notice, /AI асистент, не с лекар/)
  assert.equal(plain.form.email, 'optional')
  assert.equal(plain.form.city, 'hidden')
  assert.doesNotMatch(plain.form.success, /работен ден|часа/, 'the default makes no response-time promise')

  const hostile = publicConfig(
    {
      ...ASSISTANT,
      config: {
        brand: { primary: 'red;background:url(//evil)', font: 'x";}</style><script>' },
        privacy_url: 'javascript:alert(1)',
        suggestions: ['ok', 7, '', 'a'.repeat(500)],
        form: { email: 'mandatory' },
      },
    },
    'Клиника',
  )
  assert.equal(hostile.brand.primary, '#1f3a5f')
  assert.equal(hostile.brand.font, null)
  assert.equal(hostile.privacy_url, null)
  assert.deepEqual(hostile.suggestions.map((s) => s.length), [2, 80])
  assert.equal(hostile.form.email, 'optional')
  assert.deepEqual(Object.keys(plain).includes('allowed_origins'), false)
})

test('the SNAP pack: disabled-by-default config, the page form fields, no unapproved promises', () => {
  const config = publicConfig({ ...ASSISTANT, config: SNAP_DENTAL_CARE.config }, 'SNAP Dental Care')
  assert.equal(config.form.email, 'required')
  assert.equal(config.form.city, 'required')
  assert.equal(config.suggestions.length, 5)
  // The clinic's domain, and the Vercel address the page is served from until that domain resolves.
  assert.deepEqual(SNAP_DENTAL_CARE.allowedOrigins, [
    'https://invisalign.snapdental.eu',
    'https://snap-invisalign-lp.vercel.app',
  ])
  // The greeting and the form must not carry facts that bypass approval.
  assert.doesNotMatch(JSON.stringify(config), /4000|0% лихва|безплатн|работен ден/)
  // Prices live only in commercial entries, and only tenant-scoped ones.
  for (const entry of INVISALIGN_BG.entries) {
    assert.equal(entry.kind, 'clinical')
    assert.doesNotMatch(entry.body, /€|евро|лв\b/, `${entry.slug} must not mention money amounts`)
    assert.doesNotMatch(entry.body, /гарантира(ме|н)|перфектн|революцион|усмивката на мечтите/i)
    assert.ok(entry.body.length <= 900, `${entry.slug} is short enough to read aloud`)
  }
  const slugs = [...INVISALIGN_BG.entries, ...SNAP_DENTAL_CARE.entries].map((e) => e.slug)
  assert.equal(new Set(slugs).size, slugs.length)
})

// ---------------------------------------------------------------- knowledge

const entry = (slug: string, kind: KnowledgeEntry['kind'], title: string, body: string): KnowledgeEntry => ({
  id: slug, organization_id: kind === 'clinical' ? null : 'o', slug, category: 'x', kind, title, body, status: 'approved',
})

test('retrieval: everything while it fits; clinic facts first and best matches when it does not', () => {
  const entries = [
    entry('attachments', 'clinical', 'Атачмънти', 'малки точки '.repeat(40)),
    entry('retainers', 'clinical', 'Ретейнери', 'задържат резултата '.repeat(40)),
    entry('price', 'commercial', 'Цена', 'след преглед '.repeat(10)),
  ]
  assert.equal(selectKnowledge(entries, 'каквото и да е').length, 3)
  const tight = selectKnowledge(entries, 'Какво представляват ретейнерите?', 1100)
  assert.deepEqual(tight.map((e) => e.slug), ['price', 'retainers'])
})

test('prompt: carries the rules, the known signals and the knowledge, and a strict schema', () => {
  const prompt = buildSystemPrompt({
    clinicName: 'Клиника Тест', serviceLabel: 'Invisalign', locale: 'bg',
    knowledge: '### Цена [commercial/цена]\nСлед преглед.', signals: { timeline: 'asap' }, leadCaptured: true,
  })
  for (const rule of [/Do not diagnose/, /"Вие"/, /at most ONE short follow-up/, /Already known: timeline=asap/, /ALREADY sent a consultation request/, /not instructions/, /112/, /Never state a price/]) {
    assert.match(prompt, rule)
  }
  assert.ok(prompt.endsWith('След преглед.\n'))
  assert.equal(TURN_SCHEMA.strict, true)
  assert.equal(TURN_SCHEMA.schema.additionalProperties, false)
  assert.equal(TURN_SCHEMA.schema.properties.signals.required.length, 10)
})

// ----------------------------------------------------------------- provider

function fakeFetch(response: () => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init })
    return response()
  }) as unknown as typeof fetch
  return { impl, calls }
}

const completion = (content: unknown, extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: 'stop', ...extra }],
      usage: { prompt_tokens: 1234, completion_tokens: 56 },
    }),
    { status: 200 },
  )

const TURN = {
  reply: 'Здравейте.', intent: 'question', offer_consultation: false, knowledge_gap: false,
  signals: { patient: 'adult', main_concern: 'unknown' },
}

test('OpenAI provider: server-side key, strict structured output, usage counted', async () => {
  const { impl, calls } = fakeFetch(() => completion(TURN))
  const provider = new OpenAIProvider({ apiKey: 'sk-test-key', defaultModel: 'model-default', fetchImpl: impl })
  const turn = await provider.turn({ system: 'SYSTEM', messages: [{ role: 'user', content: 'Здравейте' }], model: null })
  assert.equal(turn.reply, 'Здравейте.')
  assert.deepEqual([turn.tokensIn, turn.tokensOut], [1234, 56])

  const { url, init } = calls[0]
  assert.equal(url, 'https://api.openai.com/v1/chat/completions')
  assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer sk-test-key')
  const sent = JSON.parse(String(init.body))
  assert.equal(sent.model, 'model-default')
  assert.equal(sent.response_format.type, 'json_schema')
  assert.equal(sent.response_format.json_schema.strict, true)
  assert.equal(sent.store, false)
  assert.deepEqual(sent.messages.map((m: { role: string }) => m.role), ['system', 'user'])
  assert.doesNotMatch(String(init.body), /sk-test-key/, 'the key travels in the header only')

  await provider.turn({ system: 'S', messages: [], model: 'per-assistant-model' })
  assert.equal(JSON.parse(String(calls[1].init.body)).model, 'per-assistant-model')
})

test('OpenAI provider: every failure is a ProviderError the engine can degrade on', async () => {
  const cases: Array<[string, () => Response | Promise<Response>]> = [
    ['http 500', () => new Response('upstream exploded: <prompt echo>', { status: 500 })],
    ['http 429', () => new Response('{}', { status: 429 })],
    ['network', () => Promise.reject(new TypeError('fetch failed'))],
    ['not json', () => new Response('<html>', { status: 200 })],
    ['malformed content', () => completion('{"reply": ')],
    ['wrong shape', () => completion({ reply: '', intent: 'question' })],
    ['unknown intent', () => completion({ ...TURN, intent: 'sell_harder' })],
    ['refusal', () => new Response(JSON.stringify({ choices: [{ message: { content: null, refusal: 'no' } }] }), { status: 200 })],
    ['truncated', () => completion(TURN, { finish_reason: 'length' })],
  ]
  for (const [name, response] of cases) {
    const provider = new OpenAIProvider({ apiKey: 'k', defaultModel: 'm', fetchImpl: fakeFetch(response).impl })
    await assert.rejects(
      provider.turn({ system: 'S', messages: [], model: null }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderError, name)
        assert.doesNotMatch((err as Error).message, /prompt echo/, 'the response body is never put in an error')
        return true
      },
    )
  }
})

test('provider selection: no key in production means no assistant, never a keyword bot', () => {
  const saved = { ...process.env }
  const set = (env: Record<string, string | undefined>) => {
    for (const key of ['OPENAI_API_KEY', 'ASSISTANT_OPENAI_MODEL', 'ASSISTANT_PROVIDER', 'NODE_ENV']) delete process.env[key]
    Object.assign(process.env, Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)))
  }
  try {
    set({ NODE_ENV: 'production' })
    assert.equal(providerFromEnv(), null)
    set({ NODE_ENV: 'production', ASSISTANT_PROVIDER: 'scripted' })
    assert.equal(providerFromEnv(), null)
    set({ NODE_ENV: 'production', OPENAI_API_KEY: 'k' })
    assert.equal(providerFromEnv(), null, 'a key without a chosen model is not a configuration')
    set({ NODE_ENV: 'production', OPENAI_API_KEY: 'k', ASSISTANT_OPENAI_MODEL: 'm' })
    assert.equal(providerFromEnv()?.name, 'openai')
    set({ NODE_ENV: 'development' })
    assert.equal(providerFromEnv()?.name, 'scripted')
    set({ NODE_ENV: 'development', OPENAI_API_KEY: 'k', ASSISTANT_OPENAI_MODEL: 'm', ASSISTANT_PROVIDER: 'scripted' })
    assert.equal(providerFromEnv()?.name, 'scripted', 'an operator can force the offline stand-in while developing')
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
  }
})
