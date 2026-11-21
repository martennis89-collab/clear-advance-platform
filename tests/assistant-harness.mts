import type { PGlite } from '@electric-sql/pglite'
import type { SupabaseClient } from '@supabase/supabase-js'
import { INVISALIGN_BG } from '../lib/assistant/content/invisalign.bg.ts'
import { SNAP_DENTAL_CARE } from '../lib/assistant/content/snap-dental-care.ts'
import type { AssistantDeps } from '../lib/assistant/http.ts'
import type {
  AssistantProvider,
  ProviderSummary,
  ProviderTurn,
  TurnRequest,
} from '../lib/assistant/provider.ts'
import { ScriptedProvider } from '../lib/assistant/scripted.ts'
import { approveEntries, seedAssistant } from '../lib/assistant/seed.ts'
import { commerceDatabase, databaseClient } from './commerce-test-db.mts'

/**
 * A whole assistant, on the real migrations, with a model stand-in.
 *
 * Shared by the tests and the internal demo so that both exercise the same
 * thing: the production handlers, the production SQL, synthetic people.
 */

export const ORIGIN = 'https://invisalign.clinic-a.test'

/** Records what would have been sent to the model, and can be told to lie. */
export class RecordingProvider implements AssistantProvider {
  readonly name = 'recording'
  requests: TurnRequest[] = []
  summaries: TurnRequest[] = []
  /** When set, returned instead of the scripted answer. */
  forced: Partial<ProviderTurn> | null = null
  fail = false
  private readonly inner = new ScriptedProvider()

  async turn(request: TurnRequest): Promise<ProviderTurn> {
    this.requests.push(request)
    if (this.fail) throw new Error('provider responded 503')
    const scripted = await this.inner.turn(request)
    return { ...scripted, tokensIn: 900, tokensOut: 120, ...(this.forced ?? {}) }
  }

  async summarise(request: TurnRequest): Promise<ProviderSummary> {
    this.summaries.push(request)
    if (this.fail) throw new Error('provider responded 503')
    return {
      summary: 'Пациентът се интересува от Invisalign за подреждане на предните зъби и предпочита дискретно лечение.',
      tokensIn: 300,
      tokensOut: 40,
    }
  }
}

export interface Harness {
  db: PGlite
  admin: SupabaseClient
  provider: RecordingProvider
  deps: AssistantDeps
  /** Work scheduled for after the response (the Meta delivery). */
  deferred: Array<() => Promise<void>>
  a: string
  b: string
  publicIdA: string
  publicIdB: string
  assistantA: string
}

let ipCounter = 0
/** A fresh address, so one test's rate limit never becomes another's. */
export function freshIp(): string {
  ipCounter += 1
  return `10.${Math.floor(ipCounter / 65536) % 256}.${Math.floor(ipCounter / 256) % 256}.${ipCounter % 256}`
}

export async function createHarness(options: { approve?: string[]; approveShared?: boolean } = {}): Promise<Harness> {
  process.env.ASSISTANT_ENABLED = 'true'
  process.env.ASSISTANT_SESSION_SECRET = 'test-secret-test-secret-test-secret-0123456789'

  const db = await commerceDatabase()
  const admin = databaseClient(db)
  const org = async (slug: string) =>
    (await db.query<{ id: string }>(
      `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type)
       values ($2, $1, 'dental', 'EUR', 'Europe/Sofia', 'bg', 'BG', 'lead_generation') returning id`,
      [slug, slug === 'clinic-a' ? 'Clinic A (synthetic)' : 'Clinic B (synthetic)'],
    )).rows[0].id
  const a = await org('clinic-a')
  const b = await org('clinic-b')

  // Clinic A gets the real SNAP pack, pointed at a synthetic organisation.
  const report = await seedAssistant(admin, {
    shared: INVISALIGN_BG,
    tenant: { ...SNAP_DENTAL_CARE, organizationSlug: 'clinic-a', allowedOrigins: [ORIGIN] },
  })
  // Clinic B: another client entirely, with its own price.
  const reportB = await seedAssistant(admin, {
    shared: INVISALIGN_BG,
    tenant: {
      organizationSlug: 'clinic-b',
      service: 'invisalign',
      locale: 'bg',
      allowedOrigins: ['https://clinic-b.test'],
      config: { clinic_name: 'Clinic B' },
      entries: [
        {
          slug: 'treatment-price',
          category: 'цена',
          kind: 'commercial',
          title: 'Цена на лечението с Invisalign',
          body: 'Цената на лечението в Clinic B е 9999 €.',
          source: 'synthetic',
        },
      ],
    },
  })
  await approveEntries(admin, {
    organizationId: b,
    service: 'invisalign',
    locale: 'bg',
    slugs: ['treatment-price'],
    approvedBy: 'Synthetic Reviewer',
  })

  if (options.approveShared !== false) {
    await approveEntries(admin, {
      organizationId: null,
      service: 'invisalign',
      locale: 'bg',
      slugs: INVISALIGN_BG.entries.map((e) => e.slug),
      approvedBy: 'Synthetic Reviewer',
    })
  }
  if (options.approve?.length) {
    await approveEntries(admin, {
      organizationId: a,
      service: 'invisalign',
      locale: 'bg',
      slugs: options.approve,
      approvedBy: 'Synthetic Reviewer',
    })
  }
  await db.query(`update public.assistants set enabled = true`)
  const assistantA = (await db.query<{ id: string }>(
    `select id from public.assistants where organization_id = $1`, [a],
  )).rows[0].id

  const provider = new RecordingProvider()
  const deferred: Array<() => Promise<void>> = []
  return {
    db,
    admin,
    provider,
    deferred,
    deps: { admin, provider, afterResponse: (work) => void deferred.push(work) },
    a,
    b,
    publicIdA: report.publicId,
    publicIdB: reportB.publicId,
    assistantA,
  }
}

export function post(
  path: string,
  body: unknown,
  options: { token?: string; origin?: string | null; ip?: string } = {},
): Request {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-forwarded-for': options.ip ?? freshIp(),
  }
  if (options.origin !== null) headers.origin = options.origin ?? ORIGIN
  if (options.token) headers.authorization = `Bearer ${options.token}`
  return new Request(`https://platform.test${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
}
