/**
 * Set up (or refresh) a client's chat assistant from its knowledge pack.
 *
 *   npm run assistant:seed -- <pack>            # look only: prints what exists
 *   npm run assistant:seed -- <pack> --apply    # write
 *
 * Without --apply nothing is written. The first run is meant to be read: it
 * shows the organisation the pack points at, its keys, destination and lead
 * count, so a wrong slug or a duplicate tenant is noticed before anything is
 * created.
 *
 * What --apply does, and does not do:
 *   - never creates an organisation
 *   - creates the assistant DISABLED (or leaves an existing one's switch alone)
 *   - writes every new or changed knowledge entry as a DRAFT
 */
import { createClient } from '@supabase/supabase-js'
import { INVISALIGN_BG } from '../lib/assistant/content/invisalign.bg.ts'
import { SNAP_DENTAL_CARE } from '../lib/assistant/content/snap-dental-care.ts'
import type { SharedPack, TenantPack } from '../lib/assistant/content/types.ts'
import { seedAssistant } from '../lib/assistant/seed.ts'
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()

const PACKS: Record<string, { shared: SharedPack; tenant: TenantPack }> = {
  'snap-dental-care': { shared: INVISALIGN_BG, tenant: SNAP_DENTAL_CARE },
}

const [packName, ...flags] = process.argv.slice(2)
const pack = PACKS[packName ?? '']
if (!pack) {
  console.error(`Usage: npm run assistant:seed -- <pack> [--apply]\nPacks: ${Object.keys(PACKS).join(', ')}`)
  process.exit(1)
}

const admin = createClient(
  requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
  requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  { auth: { persistSession: false, autoRefreshToken: false } },
)

const slug = pack.tenant.organizationSlug
const { data: organization, error } = await admin
  .from('organizations')
  .select('id, name, slug, status, domain, client_type, created_at')
  .eq('slug', slug)
  .maybeSingle()
if (error) {
  console.error(`Could not read organisations: ${error.message}`)
  process.exit(1)
}
if (!organization) {
  console.error(`No organisation with slug "${slug}". Nothing was created - check the slug in the console.`)
  process.exit(1)
}

const count = async (table: string, filter: (q: any) => any = (q) => q) => {
  const { count: n } = await filter(
    admin.from(table).select('*', { count: 'exact', head: true }).eq('organization_id', organization.id),
  )
  return n ?? 0
}
const { data: destination } = await admin
  .from('integrations')
  .select('provider, enabled, test_mode')
  .eq('organization_id', organization.id)
  .maybeSingle()
const { data: assistant } = await admin
  .from('assistants')
  .select('service, enabled, allowed_origins, public_id')
  .eq('organization_id', organization.id)
  .eq('service', pack.tenant.service)
  .maybeSingle()

console.log(`Organisation   ${organization.name} (${organization.slug}) - ${organization.status}, ${organization.client_type}`)
console.log(`Domain         ${organization.domain ?? 'not set'}`)
console.log(`Created        ${organization.created_at}`)
console.log(`Active keys    ${await count('api_keys', (q) => q.is('revoked_at', null))}`)
console.log(
  `Destination    ${destination ? `${destination.provider}, ${destination.enabled ? 'enabled' : 'disabled'}, test mode ${destination.test_mode ? 'ON' : 'off'}` : 'none'}`,
)
console.log(`Leads          ${await count('leads')}`)
console.log(
  `Assistant      ${assistant ? `${assistant.service}: ${assistant.enabled ? 'ENABLED' : 'disabled'}, pages ${assistant.allowed_origins.join(', ') || 'none'}` : 'none yet'}`,
)

if (!flags.includes('--apply')) {
  console.log('\nLooked only. Re-run with --apply to create the assistant (disabled) and seed its knowledge (drafts).')
  process.exit(0)
}

const report = await seedAssistant(admin, pack)
console.log(`\nAssistant ${report.assistant}. Public id: ${report.publicId}`)
console.log(`Drafts added   ${report.inserted.length}`)
console.log(`Back to draft  ${report.redrafted.length}${report.redrafted.length ? ` (${report.redrafted.join(', ')})` : ''}`)
console.log(`Unchanged      ${report.unchanged.length}`)
console.log('\nNothing is public: the assistant is disabled unless it already was, and drafts are never served.')
