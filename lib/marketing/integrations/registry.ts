import { aiStatus } from '../ai/provider'
import type { Db } from '../service'
import { adLibraryDescriptor } from './adlibrary'
import { higgsfieldDescriptor, higgsfieldProbe } from './higgsfield'
import { metaDescriptor } from './meta'
import { isSet, type Capability, type Env, type IntegrationDescriptor, type StatusReport } from './types'

/**
 * Everything the Marketing OS touches outside its own tables, in one list,
 * for the Integration Centre.
 *
 * External services (Meta, the Ad Library, an AI provider) take their status
 * from the last live call on record. Internal ones (the CRM bridge, landing
 * pages, storage) take theirs from a probe: a read of our own database that
 * says what is actually there. Nothing is "connected" because a variable is
 * set, and what is not built says "not implemented" in so many words.
 */

export interface IntegrationEntry extends IntegrationDescriptor {
  kind: 'external' | 'internal'
  /** The `provider` value this integration's runs carry in mkt_sync_runs, if it has runs. */
  runProvider?: string
  /** For integrations whose state is read from our own database, not from a run. Runs as the signed-in user. */
  probe?: (db: Db) => Promise<StatusReport>
}

const none = (): Capability[] => []
const count = async (db: Db, table: string, build: (q: ReturnType<Db['from']>) => unknown = (q) => q.select('id', { count: 'exact', head: true })): Promise<number | null> => {
  const { count: n, error } = (await build(db.from(table))) as { count: number | null; error: unknown }
  return error ? null : (n ?? 0)
}

const aiDescriptor: IntegrationEntry = {
  kind: 'external',
  id: 'ai',
  name: 'AI provider',
  purpose: 'Text generation for the AI strategist. It reads the Marketing OS\'s own records and answers questions; it cannot publish, spend or send anything.',
  requiredEnv: ['MARKETING_AI_ENABLED', 'ANTHROPIC_API_KEY'],
  optionalEnv: ['MARKETING_AI_PROVIDER', 'MARKETING_AI_MODEL', 'OPENAI_API_KEY', 'MARKETING_AI_PRICE_IN_PER_MTOK', 'MARKETING_AI_PRICE_OUT_PER_MTOK'],
  requiredPermissions: ['An API key for the chosen provider, with access to the configured model'],
  setup: [
    'Decide the provider: Anthropic (default) or OpenAI. Set MARKETING_AI_PROVIDER to "openai" only if you choose OpenAI.',
    'Set ANTHROPIC_API_KEY (or OPENAI_API_KEY) in the deployment environment. It is read on the server only.',
    'Optionally set MARKETING_AI_MODEL. Anthropic has a default model in code; OpenAI has none, so with OpenAI this variable is required.',
    'Set MARKETING_AI_ENABLED to exactly "true". Any other value keeps AI off and the strategist answers from records only.',
    'To see an estimated cost, set MARKETING_AI_PRICE_IN_PER_MTOK and MARKETING_AI_PRICE_OUT_PER_MTOK to your contract\'s prices per million tokens. No price is hardcoded.',
    'Ask the strategist a question. The first successful answer is what marks this integration as connected.',
  ],
  docsNote: 'What is sent to the provider: the question, and the agency\'s own marketing records retrieved for it (playbooks, coverage, aggregated delivery and count-only funnel figures). No patient-level data exists in the Marketing OS to send. Competitor text is passed as delimited, untrusted data.',
  capabilities(env: Env): Capability[] {
    const status = aiStatus(env)
    const reason = status.on ? undefined : status.reason
    return [
      { key: 'answers', label: 'Answer questions from structured records, with references', available: status.on, reason },
      { key: 'drafts', label: 'Propose drafts (brief, hooks, concept, offer, experiment, weekly plan, client report, task) for a person to create', available: status.on, reason },
      { key: 'records_only', label: 'Answer from records without AI', available: true },
      { key: 'actions', label: 'Publish ads, change budgets, send messages or approve anything', available: false, reason: 'Not available to the model at all. Nothing it proposes is executed without a person pressing a button.' },
      { key: 'creative', label: 'Generate images or video', available: false, reason: 'Not done by the AI provider. Image generation is the Higgsfield integration, started by a person from a brief.' },
    ]
  },
  status(env: Env): StatusReport {
    const status = aiStatus(env)
    if (!status.on) return { status: 'not_configured', detail: status.reason }
    return { status: 'configured_unverified', detail: `${status.reason} No successful call is on record yet.` }
  },
  async probe(db: Db): Promise<StatusReport> {
    const status = aiStatus(process.env)
    if (!status.on) return { status: 'not_configured', detail: status.reason }
    const { data } = await db.from('mkt_ai_usage').select('ok, error_code, created_at, provider').order('created_at', { ascending: false }).limit(1)
    const last = (data ?? [])[0] as { ok: boolean; error_code: string | null; provider: string } | undefined
    if (!last || last.provider !== status.provider) return { status: 'configured_unverified', detail: `${status.reason} No call to this provider is on record yet.` }
    return last.ok
      ? { status: 'connected', detail: `${status.reason} The last call succeeded.` }
      : { status: 'error', detail: `The last call failed (${last.error_code ?? 'unknown'}).` }
  },
}

const crm: IntegrationEntry = {
  kind: 'internal',
  id: 'crm',
  name: 'ClearAdvance CRM',
  purpose: 'Outcomes for the enquiries a campaign produced, as COUNTS: enquiries, contacted, qualified, booked, attended, treatments, contracted value. The bridge is one database function (mkt_funnel); no name, phone, e-mail, note or lead id crosses it.',
  requiredEnv: [],
  requiredPermissions: ['Marketing staff (the function refuses anyone else)'],
  setup: [
    'On the client\'s profile, link the client to its organisation in the platform.',
    'Nothing else: the counts are read when a performance screen or report is opened.',
  ],
  docsNote: 'A lead-cohort view: every figure is about enquiries created in the window, however much later the outcome was recorded. A client with no linked organisation has no outcomes, which is shown as "not available", never as zero.',
  capabilities: () => [
    { key: 'counts', label: 'Funnel counts per campaign and ad reference', available: true },
    { key: 'patients', label: 'Patient-level data in the Marketing OS', available: false, reason: 'By design. It does not exist here and is not retrievable.' },
  ],
  status: () => ({ status: 'configured_unverified', detail: 'Internal. See the probe.' }),
  async probe(db: Db): Promise<StatusReport> {
    const { data, error } = await db.from('mkt_clients').select('id, organization_id, status')
    if (error) return { status: 'error', detail: 'Clients could not be read.' }
    const live = ((data ?? []) as { organization_id: string | null; status: string }[]).filter((c) => c.status !== 'archived')
    const linked = live.filter((c) => c.organization_id).length
    if (!live.length) return { status: 'not_configured', detail: 'There are no clients yet.' }
    if (!linked) return { status: 'not_configured', detail: `None of the ${live.length} clients is linked to an organisation, so no outcomes can be counted.` }
    return { status: 'connected', detail: `${linked} of ${live.length} clients are linked to an organisation.` }
  },
}

const landing: IntegrationEntry = {
  kind: 'internal',
  id: 'landing_pages',
  name: 'Landing pages',
  purpose: 'Attribution. An enquiry is matched to an ad or campaign only by the identifiers its landing page sent with it. Nothing is matched by date, name or likelihood.',
  requiredEnv: [],
  requiredPermissions: ['An ingestion API key for the organisation (minted in the platform console)'],
  setup: [
    'In Meta, add URL parameters to every ad so the click carries the ad and campaign ids: ad_id={{ad.id}} and campaign_id={{campaign.id}}. Verify the macro names in Meta\'s documentation.',
    'The landing page must read those parameters and send them with the lead to POST /api/v1/leads as "ad_id" (the Meta ad id) and "campaign_id" (the Meta campaign id). utm_source, utm_medium, utm_campaign and utm_content are stored too.',
    'The ad must exist here with the same id as its external id: synced from Meta, imported from a CSV export that includes ad ids, or linked by hand on the campaign page.',
    'Open Performance for the client. Enquiries that arrived without identifiers, or with ones no ad here carries, are listed as unattributed with the reason.',
  ],
  docsNote: 'If the landing page sends no ad_id and no campaign_id, enquiries are counted for the client as a whole and cannot be split by concept, angle or ad. That is a limit of the data, not something this module estimates around.',
  capabilities: () => [
    { key: 'exact', label: 'Match enquiries to ads and campaigns by exact identifier', available: true },
    { key: 'guess', label: 'Assign an enquiry to a campaign without an identifier', available: false, reason: 'By design: never done.' },
  ],
  status: () => ({ status: 'configured_unverified', detail: 'Internal. See the probe.' }),
  async probe(db: Db): Promise<StatusReport> {
    const withId = await count(db, 'mkt_ads', (q) => q.select('id', { count: 'exact', head: true }).not('external_id', 'is', null))
    const all = await count(db, 'mkt_ads')
    if (withId === null || all === null) return { status: 'error', detail: 'Ads could not be read.' }
    if (!all) return { status: 'not_configured', detail: 'There are no ads on file, so there is nothing for an enquiry to be matched to.' }
    if (!withId) return { status: 'not_configured', detail: `None of the ${all} ads has a Meta ad id, so no enquiry can be matched to one.` }
    return { status: 'configured_unverified', detail: `${withId} of ${all} ads carry a Meta ad id and can be matched. Whether a landing page actually sends ids shows on the Performance screen as attributed and unattributed enquiries.` }
  },
}

const followup: IntegrationEntry = {
  kind: 'internal',
  id: 'followup',
  name: 'Follow-up module',
  purpose: 'The clinic-side patient follow-up (outcomes of consultations, tasks, e-mail sequences). It exists in the platform and is a separate module.',
  requiredEnv: [],
  requiredPermissions: [],
  setup: ['Nothing to set up here. The Marketing OS does not read follow-up data.'],
  docsNote: 'The only thing marketing sees of what happens after an enquiry is the funnel counts from the CRM bridge. Follow-up reasons, messages, consents and outcomes are not read by this module and never go to an ad platform.',
  capabilities: () => [
    { key: 'read', label: 'Read follow-up records from the Marketing OS', available: false, reason: 'Not implemented, deliberately. Funnel counts only.' },
  ],
  status: () => ({ status: 'not_configured', detail: 'Not read by the Marketing OS beyond funnel counts.' }),
}

const resend: IntegrationEntry = {
  kind: 'internal',
  id: 'resend',
  name: 'Resend (transactional e-mail)',
  purpose: 'The platform\'s existing e-mail provider, used for clinic notifications. The Marketing OS does not send e-mail.',
  requiredEnv: ['RESEND_API_KEY'],
  requiredPermissions: [],
  setup: ['Nothing to set up here. Reports are read and approved in the Marketing OS and are not e-mailed by this module.'],
  docsNote: 'A report is shared by a person, outside this module. There is no "send report" button because there is no sending code.',
  capabilities: () => [
    { key: 'send_reports', label: 'E-mail a marketing report', available: false, reason: 'Not implemented.' },
  ],
  status: (env: Env) => isSet(env, 'RESEND_API_KEY')
    ? { status: 'configured_unverified', detail: 'The platform has a Resend key. The Marketing OS does not use it.' }
    : { status: 'not_configured', detail: 'Not set: RESEND_API_KEY. The Marketing OS does not use it either way.' },
}

const storage: IntegrationEntry = {
  kind: 'internal',
  id: 'storage',
  name: 'Object storage',
  purpose: 'Creative files, in the private Supabase Storage bucket "marketing-assets". Files are reached through signed links only.',
  requiredEnv: ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'],
  requiredPermissions: ['Marketing staff to read; the "write" permission to upload or remove'],
  setup: [
    'Apply migration 0038 to the database: it creates the bucket and its policies.',
    'Nothing else. Uploads happen in the Creative library.',
  ],
  docsNote: 'Without the bucket, the Creative library still records links to files kept elsewhere (external link).',
  capabilities: none,
  status: () => ({ status: 'configured_unverified', detail: 'Internal. See the probe.' }),
  async probe(db: Db): Promise<StatusReport> {
    try {
      const { error } = await db.storage.from('marketing-assets').list('', { limit: 1 })
      if (error) return { status: 'error', detail: 'The bucket "marketing-assets" could not be listed. Check that migration 0038 has been applied and that Storage is enabled.' }
      return { status: 'connected', detail: 'The bucket "marketing-assets" answered a listing just now.' }
    } catch {
      return { status: 'error', detail: 'Storage could not be reached.' }
    }
  },
}

const webhooks: IntegrationEntry = {
  kind: 'internal',
  id: 'webhooks',
  name: 'Webhooks',
  purpose: 'Notifying another system when something happens in the Marketing OS, or being notified by one.',
  requiredEnv: [],
  requiredPermissions: [],
  setup: ['Not implemented. There is no endpoint to register and none to receive on.'],
  docsNote: 'The worker at /api/v1/marketing/run is not a webhook: it is a scheduled job protected by a bearer secret.',
  capabilities: () => [
    { key: 'outgoing', label: 'Outgoing webhooks', available: false, reason: 'Not implemented.' },
    { key: 'incoming', label: 'Incoming webhooks', available: false, reason: 'Not implemented.' },
  ],
  status: () => ({ status: 'not_configured', detail: 'Not implemented.' }),
}

export const INTEGRATIONS: IntegrationEntry[] = [
  { ...metaDescriptor, kind: 'external', runProvider: 'meta' },
  { ...adLibraryDescriptor, kind: 'external', runProvider: 'meta_ad_library' },
  { ...higgsfieldDescriptor, kind: 'external', probe: (db) => higgsfieldProbe(db) },
  aiDescriptor,
  crm,
  landing,
  followup,
  resend,
  storage,
  webhooks,
]

/** Variable names and whether each is set. Never a value, a length or a prefix. */
export function credentialState(entry: IntegrationDescriptor, env: Env): { required: { name: string; set: boolean }[]; optional: { name: string; set: boolean }[] } {
  const state = (names: string[]) => names.map((name) => ({ name, set: isSet(env, name) }))
  return { required: state(entry.requiredEnv), optional: state(entry.optionalEnv ?? []) }
}
