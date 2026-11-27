import { MarketingError, list, log, must, recordAsset, type Db } from '../service'
import type { Asset, Brief } from '../types'
import {
  ERROR_ADVICE, IntegrationError, fetchJson, isRecord, isSet, normaliseError, optionalString, record, redact, requiredString,
  type Capability, type Env, type Fact, type IntegrationDescriptor, type StatusReport,
} from './types'

/**
 * Higgsfield: image generation from a brief, when a person asks for it.
 *
 * Built to the contract in Higgsfield's OFFICIAL Node SDK, @higgsfield/client
 * 0.2.6 (npm, published 2026-09-17 by Higgsfield's own maintainers; README.md,
 * dist/v2/client.js and dist/v2/types.d.ts, read 26 November 2026):
 *
 *   base URL           https://api.higgsfield.ai
 *   authentication     header `Authorization: Key KEY_ID:KEY_SECRET`, server side only
 *   submit             POST /<model endpoint>, the input as the JSON body
 *   answer             { status, request_id, status_url, cancel_url, images?: [{url}], video?: {url} }
 *   status             GET /requests/<request_id>/status
 *   statuses           queued | in_progress | completed | failed | nsfw
 *                      ("failed" and "nsfw": credits refunded, per the README)
 *   errors             401 bad credentials; 403 not enough credits; 400 bad input; 422 validation
 *
 * The API reference itself (docs.higgsfield.ai, cloud.higgsfield.ai) could NOT
 * be reached from the environment this was written in. So:
 *
 *   the model endpoint is configured, not chosen here: the SDK's own example
 *   image endpoint is 'flux-pro/kontext/max/text-to-image', with the input
 *   fields prompt, aspect_ratio, safety_tolerance and seed; this adapter sends
 *   prompt and, where the brief's format has one of the README's ratios,
 *   aspect_ratio. A model whose input differs answers 400 or 422, shown as is;
 *
 *   video is not offered: the only video endpoint the SDK documents is
 *   image-to-video, which needs a reference image at a public URL, and handing
 *   a private creative to a provider by link is a decision this module does
 *   not make for anyone;
 *
 *   no cost is shown: the documented answer carries no cost field, and pricing
 *   is not in the SDK. Whether the API needs a separate balance or plan could
 *   not be confirmed from an official page.
 *
 * What it never does: publish, attach the result to an ad, or approve it. The
 * file becomes a draft asset linked to the brief, through recordAsset, exactly
 * as a manual upload does, and goes for review the same way.
 */

export const HIGGSFIELD_CREDENTIALS_ENV = 'HIGGSFIELD_CREDENTIALS'
export const HIGGSFIELD_IMAGE_ENDPOINT_ENV = 'HIGGSFIELD_IMAGE_ENDPOINT'
const HIGGSFIELD_BASE_ENV = 'HIGGSFIELD_API_BASE'
export const HIGGSFIELD_PROVIDER = 'higgsfield'

/** The ceiling on a downloaded result. A larger file is refused, not truncated. */
const MAX_RESULT_BYTES = 200 * 1024 * 1024
const RESULT_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'video/mp4', 'video/webm', 'video/quicktime'])
// The aspect ratios that appear in the SDK's documentation, by our format. Others are not sent.
const RATIO_FOR_FORMAT: Record<string, string> = { static_1x1: '1:1', video_9x16: '9:16' }

export interface GenerationRequest {
  /** The brief this is an execution of. */
  briefId: string
  prompt: string
  /** A key of FORMATS in lib/marketing/types.ts. */
  format: string
  referenceAssetIds?: string[]
}

export type GenerationStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export interface GenerationJob {
  externalJobId: string
  status: GenerationStatus
  error?: string
  /** Where the finished file can be fetched, when the provider gave one. */
  resultUrl?: string | null
  resultKind?: 'image' | 'video' | null
}

export interface GeneratedAsset { bytes: Uint8Array; mime: string; width?: number; height?: number; durationS?: number; model?: string }

export interface CreativeGenerationProvider {
  readonly name: string
  readonly mode: 'live' | 'fixture'
  /** What `submitImage` uses, recorded on the job and the asset. */
  readonly imageModel: string | null
  submitImage(request: GenerationRequest): Promise<GenerationJob>
  submitVideo(request: GenerationRequest & { durationS?: number }): Promise<GenerationJob>
  status(externalJobId: string): Promise<GenerationJob>
  fetchAsset(externalJobId: string): Promise<GeneratedAsset>
  /** In the provider's own credits or currency, with the unit said. Null when the provider does not quote. */
  estimateCost(request: GenerationRequest, kind: 'image' | 'video'): Promise<{ amount: number; unit: string } | null>
}

// ------------------------------------------------------------ configuration
export interface HiggsfieldConfig { keyId: string; keySecret: string; imageEndpoint: string | null; base: string }

export function higgsfieldConfig(env: Env = process.env): { ok: true; config: HiggsfieldConfig } | { ok: false; reason: string } {
  if (!isSet(env, HIGGSFIELD_CREDENTIALS_ENV)) return { ok: false, reason: `Not set: ${HIGGSFIELD_CREDENTIALS_ENV}. Use the manual workflow until it is.` }
  // "KEY_ID:KEY_SECRET", exactly two parts, as the SDK requires of its `credentials`.
  const parts = env[HIGGSFIELD_CREDENTIALS_ENV]!.trim().split(':')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: `${HIGGSFIELD_CREDENTIALS_ENV} must be "KEY_ID:KEY_SECRET", as Higgsfield issues them.` }
  const endpoint = env[HIGGSFIELD_IMAGE_ENDPOINT_ENV]?.trim().replace(/^\/+/, '') ?? ''
  // It becomes a URL path: letters, digits, dots, dashes, underscores and slashes only.
  const imageEndpoint = endpoint && /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(endpoint) && !endpoint.includes('..') ? endpoint : null
  const standIn = env.NODE_ENV !== 'production' && isSet(env, HIGGSFIELD_BASE_ENV) ? env[HIGGSFIELD_BASE_ENV]!.trim().replace(/\/$/, '') : null
  return { ok: true, config: { keyId: parts[0], keySecret: parts[1], imageEndpoint, base: standIn ?? 'https://api.higgsfield.ai' } }
}

// ------------------------------------------------------------------- errors
/** Status codes as the official SDK's v2 client maps them (dist/v2/client.js). 429 is not mentioned there and is treated as a rate limit by HTTP meaning. */
export function classifyHiggsfieldError(status: number, body: unknown, secrets: string[] = []): IntegrationError {
  const detail = isRecord(body) ? body.detail : null
  const said = typeof detail === 'string' ? detail : detail ? JSON.stringify(detail) : null
  const tail = said ? ` Higgsfield said: "${redact(said, secrets).slice(0, 200)}"` : ''
  if (status === 401) return new IntegrationError('auth', `${ERROR_ADVICE.auth} (HTTP 401)`, { httpStatus: status })
  if (status === 403) return new IntegrationError('permission', `Not enough credits on the Higgsfield API account, or the key may not use this. Top up or check the key in Higgsfield. (HTTP 403)${tail}`, { httpStatus: status })
  if (status === 400 || status === 422) return new IntegrationError('unknown', `Higgsfield refused the input for this model. Check ${HIGGSFIELD_IMAGE_ENDPOINT_ENV} and the model's inputs. (HTTP ${status})${tail}`, { httpStatus: status })
  if (status === 404) return new IntegrationError('not_found', `Higgsfield does not know that model endpoint or job. (HTTP 404)`, { httpStatus: status })
  if (status === 429) return new IntegrationError('rate_limit', `${ERROR_ADVICE.rate_limit} (HTTP 429)`, { httpStatus: status, retryable: true })
  if (status >= 500) return new IntegrationError('unknown', `Higgsfield had a server error. (HTTP ${status})`, { httpStatus: status, retryable: true })
  return new IntegrationError('unknown', `Higgsfield answered HTTP ${status}.${tail}`, { httpStatus: status })
}

/** The SDK's statuses in ours. `canceled` appears in the SDK README's job statuses, though not in its V2 status type. */
export function generationStatusFor(raw: string | null): { status: GenerationStatus; error?: string } {
  switch (raw) {
    case 'queued': return { status: 'queued' }
    case 'in_progress': return { status: 'running' }
    case 'completed': return { status: 'succeeded' }
    case 'failed': return { status: 'failed', error: 'Higgsfield reports that the generation failed. Its documentation says credits are refunded for a failed request.' }
    case 'nsfw': return { status: 'failed', error: 'Higgsfield\'s moderation rejected the result. Its documentation says credits are refunded. Change the prompt before trying again.' }
    case 'canceled':
    case 'cancelled': return { status: 'cancelled', error: 'Cancelled at Higgsfield.' }
    default: throw new IntegrationError('invalid_response', `Higgsfield answered with a status this adapter does not know (${(raw ?? 'none').slice(0, 40)}).`)
  }
}

/** One documented answer (V2Response) as a job. */
export function toGenerationJob(body: unknown): GenerationJob {
  const r = record(body, 'the response')
  const id = requiredString(r.request_id, 'request_id')
  if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) throw new IntegrationError('invalid_response', 'Higgsfield returned a request id this adapter will not put in a URL.')
  const mapped = generationStatusFor(optionalString(r.status))
  const image = Array.isArray(r.images) && isRecord(r.images[0]) ? optionalString(r.images[0].url) : null
  const video = isRecord(r.video) ? optionalString(r.video.url) : null
  return { externalJobId: id, status: mapped.status, error: mapped.error, resultUrl: image ?? video, resultKind: image ? 'image' : video ? 'video' : null }
}

// ------------------------------------------------------------------ adapter
export interface HiggsfieldOptions extends HiggsfieldConfig {
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
}

export class HiggsfieldProvider implements CreativeGenerationProvider {
  readonly name = 'Higgsfield'
  readonly mode = 'live' as const
  readonly imageModel: string | null

  constructor(private readonly options: HiggsfieldOptions) {
    this.imageModel = options.imageEndpoint
  }

  private get secrets(): string[] {
    return [this.options.keySecret, `${this.options.keyId}:${this.options.keySecret}`]
  }

  private async call(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<unknown> {
    const { json } = await fetchJson(`${this.options.base}/${path.replace(/^\/+/, '')}`, {
      method: init.method,
      headers: { Authorization: `Key ${this.options.keyId}:${this.options.keySecret}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      fetchImpl: this.options.fetchImpl, sleep: this.options.sleep, timeoutMs: this.options.timeoutMs ?? 60_000,
      // A submission is billable: it is sent once and never retried, so a slow answer cannot become two charges.
      retries: init.method === 'POST' ? 0 : 2,
      secrets: this.secrets,
      classify: (status, body) => classifyHiggsfieldError(status, body, this.secrets),
    })
    return json
  }

  async submitImage(request: GenerationRequest): Promise<GenerationJob> {
    if (!this.options.imageEndpoint) throw new IntegrationError('not_configured', `Set ${HIGGSFIELD_IMAGE_ENDPOINT_ENV} to the Higgsfield model endpoint to use for images.`)
    const prompt = request.prompt.trim()
    if (prompt.length < 10) throw new IntegrationError('not_configured', 'The brief has no production prompt yet. Write the brief first.')
    const input: Record<string, unknown> = { prompt: prompt.slice(0, 8000) }
    const ratio = RATIO_FOR_FORMAT[request.format]
    if (ratio) input.aspect_ratio = ratio
    return toGenerationJob(await this.call(this.options.imageEndpoint, { method: 'POST', body: input }))
  }

  async submitVideo(): Promise<GenerationJob> {
    throw new IntegrationError('not_configured', 'Video generation through the API is not offered: the only video endpoint Higgsfield\'s SDK documents needs a reference image at a public link. Use the manual workflow for video.')
  }

  async status(externalJobId: string): Promise<GenerationJob> {
    if (!/^[A-Za-z0-9-]{8,80}$/.test(externalJobId)) throw new IntegrationError('not_found', 'That is not a Higgsfield request id.')
    return toGenerationJob(await this.call(`requests/${externalJobId}/status`, { method: 'GET' }))
  }

  /**
   * The finished file. Fetched from the link Higgsfield gave, WITHOUT our
   * credentials: the link is on whatever host serves the media, and the key is
   * for the API alone.
   */
  async fetchAsset(externalJobId: string): Promise<GeneratedAsset> {
    const job = await this.status(externalJobId)
    if (job.status !== 'succeeded' || !job.resultUrl) throw new IntegrationError('not_found', 'The generation has not finished, so there is no file to fetch yet.')
    let url: URL
    try {
      url = new URL(job.resultUrl)
    } catch {
      throw new IntegrationError('invalid_response', 'Higgsfield gave a result link that is not a URL.')
    }
    const local = this.options.base.startsWith('http://') && url.protocol === 'http:'
    if (url.protocol !== 'https:' && !local) throw new IntegrationError('invalid_response', 'Higgsfield gave a result link that is not https.')
    const fetchImpl = this.options.fetchImpl ?? fetch
    let res: Response
    try {
      res = await fetchImpl(url.toString(), { method: 'GET', cache: 'no-store', signal: AbortSignal.timeout(this.options.timeoutMs ?? 120_000) })
    } catch {
      throw new IntegrationError('network', 'The finished file could not be downloaded from Higgsfield.', { retryable: true })
    }
    if (!res.ok) throw new IntegrationError('not_found', `The finished file could not be downloaded (HTTP ${res.status}). The link may have expired; check the job again.`, { httpStatus: res.status })
    const mime = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!RESULT_MIME.has(mime)) throw new IntegrationError('invalid_response', `The finished file is of a type the library does not accept (${mime.slice(0, 60) || 'none given'}).`)
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > MAX_RESULT_BYTES) throw new IntegrationError('invalid_response', 'The finished file is larger than the library accepts.')
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.byteLength > MAX_RESULT_BYTES) throw new IntegrationError('invalid_response', 'The finished file is larger than the library accepts.')
    if (!bytes.byteLength) throw new IntegrationError('invalid_response', 'The finished file is empty.')
    return { bytes, mime, model: this.imageModel ?? undefined }
  }

  async estimateCost(): Promise<null> {
    // Not in the documented answer and not in the SDK; nothing is invented.
    return null
  }
}

/** The live adapter, or null with the reason when the environment does not have what it needs. */
export function generationProviderFromEnv(env: Env = process.env): { provider: HiggsfieldProvider; secrets: string[] } | { provider: null; reason: string } {
  const config = higgsfieldConfig(env)
  if (!config.ok) return { provider: null, reason: config.reason }
  if (!config.config.imageEndpoint) return { provider: null, reason: `Not set: ${HIGGSFIELD_IMAGE_ENDPOINT_ENV} (the Higgsfield model endpoint for images, from Higgsfield's API documentation).` }
  return { provider: new HiggsfieldProvider(config.config), secrets: [config.config.keySecret] }
}

// ------------------------------------------------------------- the workflow
export interface GenerationJobRow {
  id: string; brief_id: string; client_id: string; provider: string; kind: 'image' | 'video'; model: string
  external_job_id: string | null; status: GenerationStatus; cost: Record<string, unknown>; error: string | null
  asset_id: string | null; requested_by: string | null; created_at: string; updated_at: string; finished_at: string | null
}

/**
 * Ask the provider for an image from a brief. The job row is written before
 * the request so that a request that reaches Higgsfield and then fails on our
 * side is still on record; it is updated with the answer either way.
 */
export async function requestGeneration(db: Db, provider: CreativeGenerationProvider, brief: Brief, options: { secrets?: string[] } = {}): Promise<GenerationJobRow> {
  if (brief.status === 'archived') throw new MarketingError('This brief is archived.')
  if (!provider.imageModel) throw new MarketingError('No image model is configured for the provider.')
  const job = (await must(db.from('mkt_generation_jobs').insert({
    brief_id: brief.id, client_id: brief.client_id, provider: HIGGSFIELD_PROVIDER, kind: 'image', model: provider.imageModel, status: 'queued',
  }).select().single(), 'generation job')) as unknown as GenerationJobRow
  try {
    const answer = await provider.submitImage({ briefId: brief.id, prompt: brief.prompt, format: brief.format })
    const updated = (await must(db.from('mkt_generation_jobs').update({
      external_job_id: answer.externalJobId, status: answer.status, error: answer.error ?? null, updated_at: new Date().toISOString(),
      finished_at: ['failed', 'cancelled'].includes(answer.status) ? new Date().toISOString() : null,
    }).eq('id', job.id).select().single(), 'generation job')) as unknown as GenerationJobRow
    await log(db, 'generation.requested', { type: 'brief', id: brief.id, clientId: brief.client_id }, { provider: HIGGSFIELD_PROVIDER, kind: 'image', job: job.id, status: answer.status })
    return updated
  } catch (err) {
    const normal = normaliseError(err, options.secrets)
    await db.from('mkt_generation_jobs').update({ status: 'failed', error: normal.message, updated_at: new Date().toISOString(), finished_at: new Date().toISOString() }).eq('id', job.id)
    await log(db, 'generation.failed', { type: 'brief', id: brief.id, clientId: brief.client_id }, { provider: HIGGSFIELD_PROVIDER, job: job.id, error_kind: normal.kind })
    throw new MarketingError(`Higgsfield did not accept the request: ${normal.message}`)
  }
}

/** Where a generated file is put, in the shape the Creative library records (app/marketing/library/rules.ts ASSET_PATH). */
export function generatedPath(clientCode: string, mime: string, uuid: string = crypto.randomUUID()): string {
  const ext = mime.split('/')[1]?.replace('quicktime', 'mov').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '') || 'bin'
  return `${clientCode}/${uuid}-higgsfield.${ext}`
}

export type StoreFile = (path: string, bytes: Uint8Array, mime: string) => Promise<void>

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Ask once how a job stands. On success the file is downloaded on the server,
 * stored in the private bucket and recorded as a draft generated asset linked
 * to the brief. Asking again after that changes nothing: the job already
 * points at its asset.
 */
export async function checkGeneration(
  db: Db, provider: CreativeGenerationProvider, jobId: string, store: StoreFile, options: { secrets?: string[] } = {},
): Promise<{ job: GenerationJobRow; asset: Asset | null; duplicate: boolean }> {
  const job = (await must(db.from('mkt_generation_jobs').select('*').eq('id', jobId).maybeSingle(), 'generation job')) as unknown as GenerationJobRow | null
  if (!job) throw new MarketingError('That generation job does not exist.')
  if (job.asset_id || ['failed', 'cancelled'].includes(job.status)) return { job, asset: null, duplicate: false }
  if (!job.external_job_id) throw new MarketingError('Higgsfield never accepted this request, so there is nothing to check.')

  const now = () => new Date().toISOString()
  try {
    const state = await provider.status(job.external_job_id)
    if (state.status !== 'succeeded') {
      const done = state.status === 'failed' || state.status === 'cancelled'
      const updated = (await must(db.from('mkt_generation_jobs').update({ status: state.status, error: state.error ?? null, updated_at: now(), finished_at: done ? now() : null }).eq('id', job.id).select().single(), 'generation job')) as unknown as GenerationJobRow
      return { job: updated, asset: null, duplicate: false }
    }

    const brief = (await must(db.from('mkt_briefs').select('*').eq('id', job.brief_id).maybeSingle(), 'brief')) as unknown as Brief | null
    if (!brief) throw new MarketingError('The brief this was generated from no longer exists.')
    const client = (await must(db.from('mkt_clients').select('id, code').eq('id', job.client_id).maybeSingle(), 'client')) as { id: string; code: string } | null
    if (!client) throw new MarketingError('The client this was generated for no longer exists.')

    const file = await provider.fetchAsset(job.external_job_id)
    const sha = await sha256Hex(file.bytes)
    // Recorded first as a duplicate check: the same bytes already in the library are not stored twice.
    const same = await list<Asset>(db.from('mkt_assets').select('*').eq('sha256', sha).eq('client_id', client.id), 'duplicate check')
    let asset = same.find((a) => a.status !== 'archived') ?? null
    let duplicate = Boolean(asset)
    if (!asset) {
      const path = generatedPath(client.code, file.mime)
      await store(path, file.bytes, file.mime)
      const recorded = await recordAsset(db, {
        clientId: client.id, briefId: brief.id, kind: file.mime.startsWith('video/') ? 'video' : 'image', title: brief.title,
        storagePath: path, mime: file.mime, bytes: file.bytes.byteLength, sha256: sha,
        source: 'generated', provider: HIGGSFIELD_PROVIDER, model: job.model, externalJobId: job.external_job_id, prompt: brief.prompt,
      })
      asset = recorded.asset
      duplicate = Boolean(recorded.duplicateOf)
    }
    const updated = (await must(db.from('mkt_generation_jobs').update({ status: 'succeeded', error: null, asset_id: asset.id, updated_at: now(), finished_at: now() }).eq('id', job.id).select().single(), 'generation job')) as unknown as GenerationJobRow
    await log(db, 'generation.completed', { type: 'asset', id: asset.id, clientId: client.id }, { provider: HIGGSFIELD_PROVIDER, job: job.id, duplicate })
    return { job: updated, asset, duplicate }
  } catch (err) {
    if (err instanceof MarketingError) throw err
    const normal = normaliseError(err, options.secrets)
    // A check that fails leaves the job as it was: asking again later may work. Only the error is noted.
    await db.from('mkt_generation_jobs').update({ error: normal.message, updated_at: now() }).eq('id', job.id)
    throw new MarketingError(`The job could not be checked: ${normal.message}`)
  }
}

// --------------------------------------------------------------- descriptor
const SDK = 'Higgsfield official SDK @higgsfield/client 0.2.6 (npm, published 2026-09-17 by higgsfield.ai maintainers): README.md, dist/v2/client.js, dist/v2/types.d.ts, read 2026-11-26'
const UNREACHABLE = 'NOT VERIFIED - could not reach docs.higgsfield.ai, cloud.higgsfield.ai or higgsfield.ai from this environment (2026-11-26)'

export const HIGGSFIELD_FACTS: Fact[] = [
  { statement: 'Public HTTP API at https://api.higgsfield.ai, server side only, header Authorization: Key KEY_ID:KEY_SECRET.', state: 'verified_docs', source: SDK },
  { statement: 'Submit: POST /<model endpoint> with the input as the JSON body; answer { status, request_id, status_url, cancel_url, images?, video? }.', state: 'verified_docs', source: SDK },
  { statement: 'Status: GET /requests/<request_id>/status; statuses queued, in_progress, completed, failed, nsfw; failed and nsfw refund credits.', state: 'verified_docs', source: SDK },
  { statement: 'Errors: 401 invalid credentials, 403 not enough credits, 400 bad input, 422 validation.', state: 'verified_docs', source: `${SDK} (dist/v2/client.js response interceptor)` },
  { statement: 'Webhooks: an hf_webhook query parameter on submit.', state: 'unsupported', source: `${SDK}. Not used: checking is on demand, from the brief page` },
  { statement: 'The model catalogue and each model\'s input schema.', state: 'awaiting_credentials', source: `${UNREACHABLE}. The model endpoint is configured in ${HIGGSFIELD_IMAGE_ENDPOINT_ENV}; the SDK's example is flux-pro/kontext/max/text-to-image` },
  { statement: 'Pricing, credits and whether the API needs its own balance or plan.', state: 'awaiting_permission', source: `${UNREACHABLE}; search excerpts say the API has its own balance in US dollars. No cost is shown` },
  { statement: 'Brand and project features of the Higgsfield web app through the API.', state: 'unsupported', source: `${SDK}: not in the documented API. The client's project link stays a manual step` },
  { statement: 'Video generation.', state: 'unsupported', source: `${SDK}: only image-to-video (needs a reference image at a public URL) is documented; not built` },
  { statement: 'Submit, poll, download into storage and record as a draft asset.', state: 'fixtures_only', source: 'tests/marketing-integrations.test.mts' },
]

export const higgsfieldDescriptor: IntegrationDescriptor = {
  id: 'higgsfield',
  name: 'Higgsfield',
  purpose: 'Image generation from a brief, when a person presses "Generate with Higgsfield". The result is downloaded into the Creative library as a draft linked to the brief and goes for review like any upload. The manual workflow (copy the prompt, generate in Higgsfield, upload the result) works with no configuration.',
  requiredEnv: [HIGGSFIELD_CREDENTIALS_ENV, HIGGSFIELD_IMAGE_ENDPOINT_ENV],
  optionalEnv: [HIGGSFIELD_BASE_ENV],
  requiredPermissions: ['A Higgsfield API key (key id and secret) with credits on the API account'],
  clientSettings: ['Higgsfield project link (https)'],
  setup: [
    'Manual workflow, always available: open the brief in Creative studio, copy the production prompt, open the client\'s Higgsfield project, generate, then upload the result on the brief page (or in Creative library with provider "higgsfield" and the job id).',
    'For the integrated workflow: create an API key in Higgsfield\'s cloud console. It comes as a key id and a key secret.',
    `In the deployment environment, set ${HIGGSFIELD_CREDENTIALS_ENV} to "KEY_ID:KEY_SECRET". It is read on the server only and never shown or stored.`,
    `Set ${HIGGSFIELD_IMAGE_ENDPOINT_ENV} to the model endpoint to use for images, as Higgsfield's API documentation names it (the official SDK's example is flux-pro/kontext/max/text-to-image).`,
    'Redeploy. "Generate with Higgsfield" appears on each brief; "Check status" fetches the result when it is ready. The first successful job marks this integration as connected.',
    'Existing Higgsfield creatives: many at once through Import (creative metadata) at /marketing/import; one at a time by uploading in Creative library with provider "higgsfield" and the Higgsfield job id.',
  ],
  links: [
    { label: 'Higgsfield API (cloud console)', url: 'https://cloud.higgsfield.ai' },
    { label: 'Higgsfield API documentation', url: 'https://docs.higgsfield.ai' },
    { label: 'Official Node SDK (source read for this adapter)', url: 'https://www.npmjs.com/package/@higgsfield/client' },
  ],
  docsNote: 'Higgsfield\'s documentation pages could not be opened from the environment the adapter was written in; the contract was read in Higgsfield\'s official SDK. Check the model\'s inputs and pricing there before the first generation.',
  unverifiedNote: 'Built to the contract in Higgsfield\'s official SDK; the API reference itself could not be read, and no real job has been run.',
  facts: HIGGSFIELD_FACTS,
  capabilities(env: Env): Capability[] {
    const ready = generationProviderFromEnv(env)
    const reason = ready.provider ? undefined : ready.reason
    return [
      { key: 'manual', label: 'Manual workflow: copy the prompt, generate in Higgsfield, upload against the brief', available: true },
      { key: 'submit_image', label: 'Submit an image generation from a brief', available: Boolean(ready.provider), reason },
      { key: 'status', label: 'Check a generation job (on request; no background polling)', available: Boolean(ready.provider), reason },
      { key: 'fetch', label: 'Download the finished file into the Creative library as a draft', available: Boolean(ready.provider), reason },
      { key: 'submit_video', label: 'Submit a video generation', available: false, reason: 'Not built: the only documented video endpoint needs a reference image at a public link.' },
      { key: 'cost', label: 'Show the cost of a generation', available: false, reason: 'Higgsfield\'s documented answer carries no cost, and pricing could not be read.' },
      { key: 'publish', label: 'Publish or attach a generated file to an ad', available: false, reason: 'Never: a generated file is a draft until a person approves it, and ads are made in Meta.' },
    ]
  },
  status: (env: Env): StatusReport => {
    const ready = generationProviderFromEnv(env)
    if (!ready.provider) return { status: 'not_configured', detail: `${ready.reason} The manual workflow needs no configuration and is available now.` }
    return { status: 'configured_unverified', detail: 'The variables are set. No job has completed yet, so nothing is known about whether they work.' }
  },
}

/** The state from the jobs on record: "connected" only after a job completed with a file. */
export async function higgsfieldProbe(db: Db, env: Env = process.env): Promise<StatusReport> {
  const base = higgsfieldDescriptor.status(env, null)
  if (base.status === 'not_configured') return base
  const { data, error } = await db.from('mkt_generation_jobs').select('status, error, asset_id, external_job_id, updated_at').eq('provider', HIGGSFIELD_PROVIDER).order('updated_at', { ascending: false }).limit(1)
  if (error) return { status: 'error', detail: 'Generation jobs could not be read. Check that migration 0039 has been applied.' }
  const last = (data ?? [])[0] as { status: string; error: string | null; asset_id: string | null; external_job_id: string | null } | undefined
  if (!last) return base
  if (last.status === 'succeeded' && last.asset_id) return { status: 'connected', detail: 'The last generation job completed and its file is in the Creative library.' }
  // Refused before Higgsfield gave it an id is a connection problem; failed after (moderation, a model error) is not.
  if (last.status === 'failed' && !last.external_job_id) return { status: 'error', detail: last.error ?? 'The last request was refused.' }
  return { status: 'configured_unverified', detail: `The last job is ${last.status}. Check it from its brief.` }
}
