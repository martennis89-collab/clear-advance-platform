import type { Capability, IntegrationDescriptor } from './types'

/**
 * Higgsfield: where the agency generates images and video.
 *
 * NO GENERATION CALL IS IMPLEMENTED. This application has no verified public
 * Higgsfield HTTP API contract - no endpoint, authentication scheme or response
 * shape that has been confirmed - and an adapter written against a guessed
 * contract would be a button that looks like it works. So there is none.
 *
 * What is supported is the manual route, and it is complete:
 *   1. export the production prompt from the brief's page in Creative studio;
 *   2. generate in Higgsfield, in the client's project;
 *   3. upload the result to the Creative library against that brief, recording
 *      Higgsfield's job id, so the file inherits the brief's concept, angle and
 *      hook and can be traced back to how it was made.
 *
 * HIGGSFIELD_API_KEY is a reserved name for a future adapter. Setting it today
 * changes nothing, and the status below says so rather than turning green.
 *
 * The interface is here so that adapter can be added without touching the
 * studio or the library: business logic would depend on this, not on a vendor.
 */

export const HIGGSFIELD_KEY_ENV = 'HIGGSFIELD_API_KEY'

export interface GenerationRequest {
  /** The brief this is an execution of. */
  briefId: string
  prompt: string
  /** A key of FORMATS in lib/marketing/types.ts. */
  format: string
  referenceAssetIds?: string[]
}

export interface GenerationJob { externalJobId: string; status: 'queued' | 'running' | 'succeeded' | 'failed'; error?: string }

export interface GeneratedAsset { bytes: Uint8Array; mime: string; width?: number; height?: number; durationS?: number; model?: string }

export interface CreativeGenerationProvider {
  readonly name: string
  readonly mode: 'live' | 'fixture'
  submitImage(request: GenerationRequest): Promise<GenerationJob>
  submitVideo(request: GenerationRequest & { durationS?: number }): Promise<GenerationJob>
  status(externalJobId: string): Promise<GenerationJob>
  fetchAsset(externalJobId: string): Promise<GeneratedAsset>
  /** In the provider's own credits or currency, with the unit said. Null when the provider does not quote. */
  estimateCost(request: GenerationRequest, kind: 'image' | 'video'): Promise<{ amount: number; unit: string } | null>
}

/** There is no adapter. Always null, whatever the environment holds. */
export function generationProviderFromEnv(): CreativeGenerationProvider | null {
  return null
}

const NOT_BUILT = 'Not implemented: there is no verified Higgsfield HTTP API contract to build against. Use the manual workflow.'

export const higgsfieldDescriptor: IntegrationDescriptor = {
  id: 'higgsfield',
  name: 'Higgsfield',
  purpose: 'Image and video generation for creatives. Supported as a manual workflow: export the prompt, generate in Higgsfield, upload the result against the brief.',
  requiredEnv: [],
  optionalEnv: [HIGGSFIELD_KEY_ENV],
  requiredPermissions: [],
  setup: [
    'Open the brief in Creative studio and use "Export prompt" to copy the production prompt.',
    'Generate in Higgsfield, in the client\'s project (the project link is on the client\'s profile).',
    'In Creative library, upload the result and choose the brief it was made from. Enter Higgsfield\'s job id in "External job id", and the model used.',
    'Confirm usage rights and send the asset for review. It is linked to the brief\'s concept, angle and hook automatically.',
    `${HIGGSFIELD_KEY_ENV} is reserved for a future adapter. Setting it today does nothing.`,
  ],
  docsNote: 'No API reference is cited because none has been verified for this application. If Higgsfield publishes a documented HTTP API, an adapter implementing CreativeGenerationProvider (lib/marketing/integrations/higgsfield.ts) is the only code that needs writing.',
  capabilities(): Capability[] {
    return [
      { key: 'manual', label: 'Manual workflow: export prompt, generate in Higgsfield, upload against the brief', available: true },
      { key: 'submit_image', label: 'Submit an image generation from the brief', available: false, reason: NOT_BUILT },
      { key: 'submit_video', label: 'Submit a video generation from the brief', available: false, reason: NOT_BUILT },
      { key: 'status', label: 'Poll a generation job', available: false, reason: NOT_BUILT },
      { key: 'fetch', label: 'Fetch the finished file into the Creative library', available: false, reason: NOT_BUILT },
      { key: 'cost', label: 'Estimate the cost of a generation', available: false, reason: NOT_BUILT },
    ]
  },
  // Never "connected": nothing here connects to anything, and a set variable does not change that.
  status: () => ({ status: 'not_configured', detail: 'No API adapter exists. The manual workflow needs no configuration and is available now.' }),
}
