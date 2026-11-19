import { randomBytes } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { PackEntry, SharedPack, TenantPack } from '@/lib/assistant/content/types'

/**
 * Copy knowledge packs into the database - as drafts.
 *
 * The rules this exists to keep:
 *
 *  - It never creates an organisation. An unknown slug is an error, not an
 *    invitation to make a second tenant.
 *  - A new assistant is created DISABLED. An existing one keeps its `enabled`
 *    flag, its public id and its allow-list untouched; only presentation
 *    config is refreshed.
 *  - A new entry is a draft. An entry whose text changed goes BACK to draft
 *    with a new version, and its approval is cleared: an approval is for the
 *    words that were read, not for whatever sits under the same slug later.
 *  - An unchanged entry is left alone, so re-running this does not undo
 *    anybody's approval.
 */

export interface SeedReport {
  assistant: 'created' | 'updated'
  publicId: string
  inserted: string[]
  redrafted: string[]
  unchanged: string[]
}

export function newAssistantPublicId(): string {
  return 'ca_as_' + randomBytes(18).toString('base64url')
}

async function upsertEntries(
  admin: SupabaseClient,
  scope: { organizationId: string | null; service: string; locale: string },
  entries: PackEntry[],
  report: SeedReport,
  label: string,
) {
  for (const entry of entries) {
    let query = admin
      .from('assistant_knowledge')
      .select('*')
      .eq('service', scope.service)
      .eq('locale', scope.locale)
      .eq('slug', entry.slug)
    query = scope.organizationId
      ? query.eq('organization_id', scope.organizationId)
      : query.is('organization_id', null)
    const { data: existing, error } = await query.maybeSingle()
    if (error) throw new Error(`lookup failed for ${entry.slug}: ${error.message}`)

    const name = `${label}/${entry.slug}`
    if (!existing) {
      const { error: insertError } = await admin.from('assistant_knowledge').insert({
        organization_id: scope.organizationId,
        service: scope.service,
        locale: scope.locale,
        slug: entry.slug,
        category: entry.category,
        kind: entry.kind,
        title: entry.title,
        body: entry.body,
        source: entry.source,
        status: 'draft',
      })
      if (insertError) throw new Error(`insert failed for ${entry.slug}: ${insertError.message}`)
      report.inserted.push(name)
      continue
    }

    if (existing.title === entry.title && existing.body === entry.body && existing.kind === entry.kind) {
      report.unchanged.push(name)
      continue
    }

    const { error: updateError } = await admin
      .from('assistant_knowledge')
      .update({
        category: entry.category,
        kind: entry.kind,
        title: entry.title,
        body: entry.body,
        source: entry.source,
        status: 'draft',
        approved_by: null,
        approved_at: null,
        version: Number(existing.version ?? 1) + 1,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
    if (updateError) throw new Error(`update failed for ${entry.slug}: ${updateError.message}`)
    report.redrafted.push(name)
  }
}

export async function seedAssistant(
  admin: SupabaseClient,
  packs: { shared: SharedPack; tenant: TenantPack },
): Promise<SeedReport> {
  const { shared, tenant } = packs
  if (shared.service !== tenant.service || shared.locale !== tenant.locale) {
    throw new Error('shared and tenant packs must be for the same service and locale')
  }

  const { data: organization, error: orgError } = await admin
    .from('organizations')
    .select('id, slug')
    .eq('slug', tenant.organizationSlug)
    .maybeSingle()
  if (orgError) throw new Error(`organisation lookup failed: ${orgError.message}`)
  if (!organization) {
    throw new Error(
      `No organisation with slug "${tenant.organizationSlug}". Seeding never creates one - check the slug.`,
    )
  }

  const { data: existing } = await admin
    .from('assistants')
    .select('*')
    .eq('organization_id', organization.id)
    .eq('service', tenant.service)
    .maybeSingle()

  let report: SeedReport
  if (existing) {
    await admin
      .from('assistants')
      .update({ config: tenant.config, updated_at: new Date().toISOString() })
      .eq('id', existing.id)
    report = { assistant: 'updated', publicId: existing.public_id, inserted: [], redrafted: [], unchanged: [] }
  } else {
    const publicId = newAssistantPublicId()
    const { error } = await admin.from('assistants').insert({
      organization_id: organization.id,
      service: tenant.service,
      public_id: publicId,
      enabled: false,
      allowed_origins: tenant.allowedOrigins,
      locale: tenant.locale,
      config: tenant.config,
    })
    if (error) throw new Error(`assistant insert failed: ${error.message}`)
    report = { assistant: 'created', publicId, inserted: [], redrafted: [], unchanged: [] }
  }

  const scope = { service: tenant.service, locale: tenant.locale }
  await upsertEntries(admin, { ...scope, organizationId: null }, shared.entries, report, 'shared')
  await upsertEntries(admin, { ...scope, organizationId: organization.id }, tenant.entries, report, tenant.organizationSlug)
  return report
}

/**
 * Approve named entries, by a named person.
 *
 * There is no "approve all". Each slug is typed out by whoever is recording the
 * approval, which is the point: a clinical answer goes live because somebody
 * read that answer, not because a script swept the table.
 */
export async function approveEntries(
  admin: SupabaseClient,
  args: {
    organizationId: string | null
    service: string
    locale: string
    slugs: string[]
    approvedBy: string
  },
): Promise<{ approved: string[]; missing: string[] }> {
  const approvedBy = args.approvedBy.trim()
  if (approvedBy.length < 3) throw new Error('approvedBy must name the person who approved the text')
  const approved: string[] = []
  const missing: string[] = []
  for (const slug of args.slugs) {
    let query = admin
      .from('assistant_knowledge')
      .select('*')
      .eq('service', args.service)
      .eq('locale', args.locale)
      .eq('slug', slug)
    query = args.organizationId
      ? query.eq('organization_id', args.organizationId)
      : query.is('organization_id', null)
    const { data: row } = await query.maybeSingle()
    if (!row || row.status === 'archived') {
      missing.push(slug)
      continue
    }
    const now = new Date().toISOString()
    const { error } = await admin
      .from('assistant_knowledge')
      .update({ status: 'approved', approved_by: approvedBy, approved_at: now, reviewed_at: now, updated_at: now })
      .eq('id', row.id)
    if (error) throw new Error(`approve failed for ${slug}: ${error.message}`)
    approved.push(slug)
  }
  return { approved, missing }
}
