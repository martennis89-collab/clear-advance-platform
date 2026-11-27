/**
 * What every connector in the Marketing OS has in common.
 *
 * Three things are kept honest here, because a screen that says "connected"
 * is believed:
 *
 *   a capability is available only when the code for it exists AND the
 *   environment has what it needs; otherwise it carries the reason it is not.
 *
 *   "connected" is a fact about a call that was made, never about a variable
 *   being set. A descriptor is handed the last LIVE run and nothing else; a
 *   run against a test fixture never reaches it.
 *
 *   an error is normalised before anyone sees it, and the credential that was
 *   used is removed from its text on the way.
 *
 * No secret is stored by this module. Every credential is an environment
 * variable read on the server, and the only thing a screen learns about one is
 * whether it is set.
 */

export type Env = Record<string, string | undefined>

export interface Capability {
  key: string
  label: string
  available: boolean
  /** Why it is not available, in words an operator can act on. */
  reason?: string
}

export type ConnectionStatus = 'not_configured' | 'configured_unverified' | 'connected' | 'error'

export const CONNECTION_LABELS: Record<ConnectionStatus, string> = {
  not_configured: 'Not configured',
  configured_unverified: 'Configured, not verified',
  connected: 'Connected',
  error: 'Error',
}

/** A row of mkt_sync_runs, as the Integration Centre reads it. */
export interface SyncRun {
  id: string
  provider: string
  client_id: string | null
  kind: string
  mode: 'live' | 'fixture'
  status: 'running' | 'ok' | 'failed'
  stats: Record<string, unknown>
  error: string | null
  started_by: string | null
  started_at: string
  finished_at: string | null
}

export interface StatusReport {
  status: ConnectionStatus
  detail: string
}

/**
 * How a statement about a provider is known. The five words are the only ones
 * used, on the page and in docs/marketing/INTEGRATIONS.md, so that "it works"
 * is never said of something that was only ever run against a fixture.
 */
export type Verification = 'verified_docs' | 'fixtures_only' | 'awaiting_credentials' | 'awaiting_permission' | 'unsupported'

export const VERIFICATION_LABELS: Record<Verification, string> = {
  verified_docs: 'Verified against official documentation',
  fixtures_only: 'Verified with fixtures only',
  awaiting_credentials: 'Awaiting live credentials',
  awaiting_permission: 'Awaiting external permission',
  unsupported: 'Unsupported',
}

export interface Fact {
  statement: string
  state: Verification
  /** Where it was read and when, or why it could not be. */
  source: string
}

export interface IntegrationDescriptor {
  id: string
  name: string
  purpose: string
  /** Names only. A value, or any part of one, is never shown. */
  requiredEnv: string[]
  optionalEnv?: string[]
  requiredPermissions: string[]
  setup: string[]
  docsNote: string
  /** Set when the adapter has not met the real service. */
  unverifiedNote?: string
  /** What is known about the provider, each statement with how it is known. Rendered as-is. */
  facts?: Fact[]
  /** Official pages for the setup steps. A link here is a page that was named in a source we read, not a promise it loads. */
  links?: { label: string; url: string }[]
  /** Non-secret settings kept per client in mkt_clients and editable on the Integration Centre. */
  clientSettings?: string[]
  capabilities(env: Env): Capability[]
  /** `lastLiveRun` is the most recent run with mode 'live', or null. A fixture run is never passed. */
  status(env: Env, lastLiveRun: SyncRun | null): StatusReport
}

export const isSet = (env: Env, name: string): boolean => Boolean(env[name]?.trim())

// ------------------------------------------------------------- fixture mode
export const FIXTURES_ENV = 'MARKETING_INTEGRATION_FIXTURES'
export const FIXTURES_ACK_ENV = 'MARKETING_FIXTURES_ACK'

/**
 * Whether "Test connection" and "Sync now" may run against the fixture
 * provider, for browser QA without credentials.
 *
 * Three conditions, all required, because local QA runs `next start` and so
 * NODE_ENV is 'production' there and cannot be the guard: the flag is exactly
 * "true", the explicit acknowledgement is exactly "not-live", and Vercel does
 * not say this is the production deployment. Neither variable is ever set in
 * production; if one is, VERCEL_ENV still refuses it there.
 */
export function fixtureMode(env: Env): { on: boolean; reason: string } {
  if (env.VERCEL_ENV?.trim() === 'production') return { on: false, reason: 'Fixtures are unavailable on the production deployment, whatever the variables say.' }
  if (env[FIXTURES_ENV]?.trim() !== 'true') return { on: false, reason: `Fixture mode is off (${FIXTURES_ENV} is not "true").` }
  if (env[FIXTURES_ACK_ENV]?.trim() !== 'not-live') return { on: false, reason: `Fixture mode needs ${FIXTURES_ACK_ENV}=not-live as well, so it cannot be switched on by one stray variable.` }
  return { on: true, reason: 'Fixture mode is on. Runs started with it are recorded as fixture runs and never count as a connection.' }
}

export const FIXTURE_SCENARIOS = ['ok', 'expired_token', 'missing_permission', 'rate_limited', 'network_error'] as const
export type FixtureScenario = (typeof FIXTURE_SCENARIOS)[number]
export const FIXTURE_SCENARIO_LABELS: Record<FixtureScenario, string> = {
  ok: 'Works', expired_token: 'Expired token', missing_permission: 'Missing permission', rate_limited: 'Rate limited', network_error: 'Network error',
}

/** A short sentence for a person, by error kind: what went wrong and what to do. Never the provider's raw text alone. */
export const ERROR_ADVICE: Record<ErrorKind, string> = {
  auth: 'Authentication failed: the credential is missing, invalid or expired. Replace it in the deployment environment and redeploy.',
  permission: 'Permission denied: the credential works but is not allowed to do this. Grant the access listed under "Permissions needed".',
  rate_limit: 'Rate limited: the provider asked us to slow down. Wait a while (an hour is safe) and try again.',
  not_found: 'Not found: the provider does not know that id, or this credential cannot see it. Check the id on the client\'s configuration.',
  timeout: 'Timed out: the provider did not answer in time. Try again; if it persists, use a shorter window.',
  network: 'Network error: the provider could not be reached from the server.',
  invalid_response: 'Unexpected answer: the provider answered in a shape this adapter does not recognise. Nothing was written.',
  not_configured: 'Not configured: a required setting is missing. See the configuration list.',
  unknown: 'The provider refused the request.',
}

export function envState(names: string[], env: Env): { name: string; set: boolean }[] {
  return names.map((name) => ({ name, set: isSet(env, name) }))
}

/**
 * The rule every external connector shares: variables missing is "not
 * configured"; set but never called is "configured, not verified"; the last
 * live call decides between "connected" and "error".
 */
export function statusFromRun(env: Env, required: string[], lastLiveRun: SyncRun | null): StatusReport {
  const missing = required.filter((name) => !isSet(env, name))
  if (missing.length) return { status: 'not_configured', detail: `Not set: ${missing.join(', ')}.` }
  if (lastLiveRun && lastLiveRun.mode !== 'live') return { status: 'configured_unverified', detail: 'Only test-fixture runs are on record. No live call has been made.' }
  if (!lastLiveRun || lastLiveRun.status === 'running') return { status: 'configured_unverified', detail: 'The variables are set. No live call has completed yet, so nothing is known about whether they work.' }
  if (lastLiveRun.status === 'failed') return { status: 'error', detail: lastLiveRun.error ?? 'The last live call failed.' }
  return { status: 'connected', detail: `The last live call (${lastLiveRun.kind}) succeeded.` }
}

// ------------------------------------------------------------------- errors
export type ErrorKind = 'auth' | 'permission' | 'rate_limit' | 'not_found' | 'timeout' | 'network' | 'invalid_response' | 'not_configured' | 'unknown'

export class IntegrationError extends Error {
  readonly kind: ErrorKind
  readonly retryable: boolean
  readonly httpStatus: number | null
  readonly code: number | null
  readonly subcode: number | null

  constructor(kind: ErrorKind, message: string, options: { retryable?: boolean; httpStatus?: number | null; code?: number | null; subcode?: number | null } = {}) {
    super(message)
    this.name = 'IntegrationError'
    this.kind = kind
    this.retryable = options.retryable ?? false
    this.httpStatus = options.httpStatus ?? null
    this.code = options.code ?? null
    this.subcode = options.subcode ?? null
  }
}

/**
 * Take every secret out of a piece of text. Applied to anything that came
 * back from a provider before it is stored or shown: a URL in an error, or an
 * echoed parameter, must not carry the token into the database.
 */
export function redact(text: string, secrets: (string | undefined | null)[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join('[redacted]')
  }
  // Belt and braces for a token that arrives URL-encoded or inside a paging link.
  return out.replace(/access_token=[^&\s"']+/gi, 'access_token=[redacted]')
}

/** A normalised error as a person reads it: what kind of failure, then the detail. Never a stack trace. */
export function explainError(normal: { kind: ErrorKind; message: string }): string {
  const advice = ERROR_ADVICE[normal.kind]
  return normal.message.includes(advice) ? normal.message : `${advice} ${normal.message}`
}

/** What is safe to store in mkt_sync_runs.error and to show on a screen. */
export function normaliseError(err: unknown, secrets: (string | undefined | null)[] = []): { kind: ErrorKind; message: string; retryable: boolean } {
  if (err instanceof IntegrationError) return { kind: err.kind, message: redact(err.message, secrets).slice(0, 500), retryable: err.retryable }
  const message = err instanceof Error ? err.message : 'Unknown failure'
  return { kind: 'unknown', message: redact(message, secrets).slice(0, 500), retryable: false }
}

// -------------------------------------------------------------------- fetch
export interface FetchJsonOptions {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  /** How many times a RETRYABLE failure is tried again. Anything else fails at once. */
  retries?: number
  backoffMs?: number
  fetchImpl?: typeof fetch
  /** Replaced in tests so a backoff does not take real time. */
  sleep?: (ms: number) => Promise<void>
  /** Removed from any error text. */
  secrets?: string[]
  /** Turn a non-2xx answer into this provider's error. Without it, the HTTP status decides. */
  classify?: (status: number, body: unknown, headers: Headers) => IntegrationError
  /** Called after every answer, success or not, so rate-limit headers can be read. */
  onResponse?: (headers: Headers) => void
}

export interface JsonResponse {
  status: number
  json: unknown
  headers: Headers
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function byStatus(status: number): IntegrationError {
  if (status === 401) return new IntegrationError('auth', 'The provider rejected the credential (HTTP 401).', { httpStatus: status })
  if (status === 403) return new IntegrationError('permission', 'The provider refused the request (HTTP 403).', { httpStatus: status })
  if (status === 404) return new IntegrationError('not_found', 'The provider does not know that resource (HTTP 404).', { httpStatus: status })
  if (status === 429) return new IntegrationError('rate_limit', 'The provider is rate limiting requests (HTTP 429).', { httpStatus: status, retryable: true })
  if (status >= 500) return new IntegrationError('unknown', `The provider had a server error (HTTP ${status}).`, { httpStatus: status, retryable: true })
  return new IntegrationError('unknown', `The provider answered HTTP ${status}.`, { httpStatus: status })
}

/**
 * One JSON request with a timeout and bounded retries.
 *
 * Only failures that can sensibly succeed on a second attempt are retried:
 * rate limits, timeouts, dropped connections and server errors. A bad token or
 * a missing permission fails immediately, because asking again changes nothing
 * and only spends the rate limit.
 *
 * The URL is never put into an error message. Callers send credentials in
 * headers, but a paging link handed back by a provider can carry one in its
 * query string, and an error is exactly where that would leak.
 */
export async function fetchJson(url: string, options: FetchJsonOptions = {}): Promise<JsonResponse> {
  const fetchImpl = options.fetchImpl ?? fetch
  const sleep = options.sleep ?? realSleep
  const retries = Math.max(0, Math.min(options.retries ?? 2, 5))
  const backoffMs = options.backoffMs ?? 1500
  const timeoutMs = options.timeoutMs ?? 20_000

  let last: IntegrationError | null = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(backoffMs * 2 ** (attempt - 1))
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      let res: Response
      try {
        res = await fetchImpl(url, { method: options.method ?? 'GET', headers: options.headers, body: options.body, signal: controller.signal, cache: 'no-store' })
      } catch (err) {
        const aborted = err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
        throw aborted
          ? new IntegrationError('timeout', `The provider did not answer within ${Math.round(timeoutMs / 1000)} seconds.`, { retryable: true })
          : new IntegrationError('network', 'The provider could not be reached.', { retryable: true })
      }
      options.onResponse?.(res.headers)

      let json: unknown = null
      let parsed = true
      try {
        json = await res.json()
      } catch {
        parsed = false
      }
      if (!res.ok) throw options.classify ? options.classify(res.status, json, res.headers) : byStatus(res.status)
      if (!parsed) throw new IntegrationError('invalid_response', 'The provider answered with something that is not JSON.', { httpStatus: res.status })
      return { status: res.status, json, headers: res.headers }
    } catch (err) {
      const error = err instanceof IntegrationError ? err : new IntegrationError('unknown', redact(err instanceof Error ? err.message : 'Unknown failure', options.secrets ?? []))
      if (!error.retryable || attempt === retries) throw error
      last = error
    } finally {
      clearTimeout(timer)
    }
  }
  // Unreachable: the loop either returns or throws. Kept so the function has one exit TypeScript can see.
  throw last ?? new IntegrationError('unknown', 'The request failed.')
}

// --------------------------------------------------------- shape validation
// By hand, as the rest of the repository validates: a provider's answer is
// untrusted input, and a field that is not what we expect is an error we name
// rather than a value we pass along.

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function record(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new IntegrationError('invalid_response', `Unexpected answer: ${what} is not an object.`)
  return value
}

export function array(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new IntegrationError('invalid_response', `Unexpected answer: ${what} is not a list.`)
  return value
}

export function requiredString(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value) throw new IntegrationError('invalid_response', `Unexpected answer: ${what} is missing.`)
  return value
}

export const optionalString = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

/** Meta sends numbers as strings ("12.34"). Anything that is not a finite, non-negative number is null. */
export function optionalNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

export const isIsoDay = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))

export const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

/** Split [since, until] into consecutive windows of at most `size` days, both ends inclusive. */
export function windows(since: string, until: string, size = 30): { since: string; until: string }[] {
  if (!isIsoDay(since) || !isIsoDay(until) || since > until) throw new IntegrationError('unknown', 'The date window is not valid.')
  const out: { since: string; until: string }[] = []
  let start = since
  while (start <= until) {
    const end = addDays(start, size - 1)
    out.push({ since: start, until: end < until ? end : until })
    start = addDays(start, size)
  }
  return out
}
