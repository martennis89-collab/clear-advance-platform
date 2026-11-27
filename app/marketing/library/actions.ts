'use server'

import { flag, lines, many, nullable, run, safeBack, text } from '@/lib/marketing/actions'
import { COMPLIANCE_CHECKLIST } from '@/lib/marketing/brief'
import { MarketingError, log, must, recordAsset, type Db } from '@/lib/marketing/service'
import { FORMATS, type Asset, type Brief, type Client, type ClientTreatment } from '@/lib/marketing/types'
import { ASSET_BUCKET, ASSET_KINDS, ASSET_MIME, ASSET_PATH, MAX_ASSET_BYTES, cleanTags } from './rules'

/**
 * The creative library's writes. Files go from the browser straight into the
 * private bucket (row level security on storage.objects admits marketing
 * writers); what arrives here is the path and the facts about the file, which
 * are checked against the stored object before anything is recorded.
 *
 * Approval is a person's act. The checklist is stored, every box is required,
 * and the database asks its own two questions (rights, patient consent) on top.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const id = (form: FormData, name: string): string | null => {
  const value = text(form, name)
  return UUID.test(value) ? value : null
}
const whole = (form: FormData, name: string, max: number): number | null => {
  const n = Number(text(form, name))
  return text(form, name) && Number.isFinite(n) && n > 0 && n <= max ? Math.round(n) : null
}
const now = () => new Date().toISOString()

async function assetOf(db: Db, assetId: string | null): Promise<Asset> {
  const asset = assetId ? ((await must(db.from('mkt_assets').select('*').eq('id', assetId).maybeSingle(), 'asset')) as unknown as Asset | null) : null
  if (!asset) throw new MarketingError('That asset does not exist.')
  return asset
}

function webUrl(raw: string): string {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('scheme')
    return url.toString()
  } catch {
    throw new MarketingError('The link must be a full web address starting with https://')
  }
}

/** An upload that will not be recorded is taken out of the bucket again, so nothing sits there without a row. */
async function discard(db: Db, path: string | null) {
  if (!path) return
  // Never a file an asset row already points at: a path can be posted by hand, and this must not become a way to delete someone's creative.
  const { data: held, error: lookup } = await db.from('mkt_assets').select('id').eq('storage_path', path).limit(1)
  if (lookup || held?.length) return
  const { error } = await db.storage.from(ASSET_BUCKET).remove([path])
  if (error) console.error('[marketing] orphaned upload not removed', error.message)
}

export async function registerAsset(form: FormData) {
  await run(safeBack(text(form, 'back'), '/marketing/library'), 'write', async ({ db }) => {
    const rawPath = nullable(form, 'storage_path')
    const storagePath = rawPath && ASSET_PATH.test(rawPath) ? rawPath : null
    try {
      if (rawPath && !storagePath) throw new MarketingError('That is not a path this library uploads to.')
      if (storagePath) {
        const taken = (await must(db.from('mkt_assets').select('id').eq('storage_path', storagePath).limit(1), 'path')) as { id: string }[]
        if (taken.length) throw new MarketingError('That file is already recorded as an asset.')
      }

      const parentId = id(form, 'parent_id')
      const parent = parentId ? await assetOf(db, parentId) : null
      const briefId = id(form, 'brief_id') ?? parent?.brief_id ?? null
      const brief = briefId ? ((await must(db.from('mkt_briefs').select('*').eq('id', briefId).maybeSingle(), 'brief')) as unknown as Brief | null) : null
      // A new version and a brief's asset belong to whoever the original belongs to; the form does not get to say otherwise.
      const clientId = parent ? parent.client_id : brief ? brief.client_id : id(form, 'client_id')
      const client = clientId ? ((await must(db.from('mkt_clients').select('*').eq('id', clientId).maybeSingle(), 'client')) as unknown as Client | null) : null
      if (clientId && !client) throw new MarketingError('Choose a client, or record it as a master asset.')
      if (storagePath && !storagePath.startsWith(`${client?.code ?? 'master'}/`)) throw new MarketingError('The file was uploaded for a different client than the one chosen. Upload it again.')

      const title = text(form, 'title')
      if (!title) throw new MarketingError('Give the asset a title.')
      const kind = text(form, 'kind')
      if (!ASSET_KINDS[kind]) throw new MarketingError('Choose what kind of asset this is.')
      const format = nullable(form, 'format')
      if (format && !FORMATS[format]) throw new MarketingError('That format is not one of ours.')

      let mime: string | null = null
      let bytes: number | null = null
      const externalUrl = storagePath ? null : nullable(form, 'external_url')
      if (storagePath) {
        // What the browser said about the file is not evidence. The stored object is.
        const { data: object, error } = await db.storage.from(ASSET_BUCKET).info(storagePath)
        if (error || !object) throw new MarketingError('The uploaded file could not be found in storage. Upload it again.')
        mime = object.contentType ?? null
        bytes = object.size ?? null
        if (!mime || !ASSET_MIME[mime]) throw new MarketingError('Only JPEG, PNG, WebP, GIF or AVIF images, MP4, MOV or WebM video, and PDF are accepted.')
        if (bytes === null || bytes <= 0) throw new MarketingError('The uploaded file is empty.')
        if (bytes > MAX_ASSET_BYTES) throw new MarketingError('The file is larger than 200 MB.')
      } else if (!externalUrl) {
        throw new MarketingError('Upload a file or give a link to it.')
      }
      const hash = text(form, 'sha256').toLowerCase()
      const containsPatient = flag(form, 'contains_patient') || kind === 'patient'
      const provider = nullable(form, 'provider')
      const ct = brief?.client_treatment_id
        ? ((await must(db.from('mkt_client_treatments').select('treatment_id').eq('id', brief.client_treatment_id).maybeSingle(), 'client treatment')) as Pick<ClientTreatment, 'treatment_id'> | null)
        : null

      const { asset, duplicateOf } = await recordAsset(db, {
        clientId: client?.id ?? null, briefId: brief?.id ?? null, parentId: parent?.id ?? null, title: title.slice(0, 200), kind, format,
        storagePath, externalUrl: externalUrl ? webUrl(externalUrl) : null, mime, bytes,
        width: storagePath ? whole(form, 'width', 100_000) : null, height: storagePath ? whole(form, 'height', 100_000) : null,
        durationS: storagePath ? (Number(text(form, 'duration_s')) > 0 && Number(text(form, 'duration_s')) < 86_400 ? Math.round(Number(text(form, 'duration_s')) * 100) / 100 : null) : null,
        sha256: storagePath && /^[0-9a-f]{64}$/.test(hash) ? hash : null,
        source: storagePath ? (provider ? 'generated' : 'upload') : 'external_link',
        provider, model: nullable(form, 'model'), externalJobId: nullable(form, 'external_job_id'),
        rights: nullable(form, 'rights'), rightsConfirmed: flag(form, 'rights_confirmed'),
        containsPatient, patientConsentRef: containsPatient ? nullable(form, 'patient_consent_ref') : null,
        treatmentId: ct?.treatment_id ?? id(form, 'treatment_id'), tags: cleanTags(lines(form, 'tags')),
      })
      if (duplicateOf) {
        if (storagePath && duplicateOf.storage_path !== storagePath) await discard(db, storagePath)
        return { to: `/marketing/library/${duplicateOf.id}`, ok: 'The same file is already on file for this client: this is it. Nothing new was stored.' }
      }
      return { to: `/marketing/library/${asset.id}`, ok: `Recorded as a draft${asset.code ? ` (${asset.code})` : ''}. It needs review before it is used.` }
    } catch (err) {
      await discard(db, storagePath)
      throw err
    }
  })
}

export async function bulkAssets(form: FormData) {
  await run(safeBack(text(form, 'back'), '/marketing/library'), 'write', async ({ db }) => {
    const ids = many(form, 'ids').filter((x) => UUID.test(x)).slice(0, 200)
    if (!ids.length) throw new MarketingError('Tick at least one asset first.')
    const op = text(form, 'op')
    if (op === 'tag') {
      const tags = cleanTags(lines(form, 'tag'))
      if (!tags.length) throw new MarketingError('Type the tag to add.')
      const rows = (await must(db.from('mkt_assets').select('id, tags').in('id', ids), 'assets')) as { id: string; tags: string[] }[]
      for (const row of rows) {
        const next = cleanTags([...row.tags, ...tags])
        if (next.length !== row.tags.length) await must(db.from('mkt_assets').update({ tags: next }).eq('id', row.id).select('id'), 'tags')
      }
      await log(db, 'asset.bulk_tagged', { type: 'asset' }, { count: rows.length, tags })
      return { ok: `Tagged ${rows.length} asset${rows.length === 1 ? '' : 's'}.` }
    }
    if (op === 'favorite' || op === 'unfavorite') {
      const rows = (await must(db.from('mkt_assets').update({ favorite: op === 'favorite' }).in('id', ids).select('id'), 'favourites')) as { id: string }[]
      await log(db, 'asset.bulk_favourite', { type: 'asset' }, { count: rows.length, favorite: op === 'favorite' })
      return { ok: `${op === 'favorite' ? 'Marked' : 'Unmarked'} ${rows.length} as favourite.` }
    }
    if (op === 'archive') {
      const rows = (await must(db.from('mkt_assets').update({ status: 'archived', approved_by: null }).in('id', ids).neq('status', 'archived').select('id'), 'archive')) as { id: string }[]
      await log(db, 'asset.bulk_archived', { type: 'asset' }, { count: rows.length })
      return { ok: `Archived ${rows.length} asset${rows.length === 1 ? '' : 's'}. The files are kept.` }
    }
    throw new MarketingError('Choose what to do with the ticked assets.')
  })
}

export async function updateAsset(form: FormData) {
  const assetId = id(form, 'id')
  await run(`/marketing/library/${assetId ?? ''}`, 'write', async ({ db }) => {
    const asset = await assetOf(db, assetId)
    const title = text(form, 'title')
    if (!title) throw new MarketingError('Give the asset a title.')
    const kind = text(form, 'kind')
    if (!ASSET_KINDS[kind]) throw new MarketingError('Choose what kind of asset this is.')
    const format = nullable(form, 'format')
    if (format && !FORMATS[format]) throw new MarketingError('That format is not one of ours.')
    const containsPatient = flag(form, 'contains_patient') || kind === 'patient'
    const externalUrl = asset.storage_path ? asset.external_url : nullable(form, 'external_url')
    if (!asset.storage_path && !externalUrl) throw new MarketingError('An asset without a file needs a link.')
    const saved = (await must(db.from('mkt_assets').update({
      title: title.slice(0, 200), kind, format, treatment_id: id(form, 'treatment_id'),
      external_url: externalUrl && !asset.storage_path ? webUrl(externalUrl) : externalUrl,
      provider: nullable(form, 'provider'), model: nullable(form, 'model'), external_job_id: nullable(form, 'external_job_id'),
      rights: nullable(form, 'rights'), rights_confirmed: flag(form, 'rights_confirmed'),
      contains_patient: containsPatient, patient_consent_ref: containsPatient ? nullable(form, 'patient_consent_ref') : null,
    }).eq('id', asset.id).select('id, status'), 'asset')) as { status: string }[]
    await log(db, 'asset.edited', { type: 'asset', id: asset.id, clientId: asset.client_id }, { rights_confirmed: flag(form, 'rights_confirmed'), contains_patient: containsPatient })
    return { ok: lostApproval(asset, saved[0]?.status) ?? 'Details saved.' }
  })
}

export async function setAssetTags(form: FormData) {
  const assetId = id(form, 'id')
  await run(`/marketing/library/${assetId ?? ''}`, 'write', async ({ db }) => {
    const asset = await assetOf(db, assetId)
    await must(db.from('mkt_assets').update({ tags: cleanTags(lines(form, 'tags')) }).eq('id', asset.id).select('id'), 'tags')
    return { ok: 'Tags saved.' }
  })
}

export async function toggleFavorite(form: FormData) {
  const assetId = id(form, 'id')
  await run(safeBack(text(form, 'back'), `/marketing/library/${assetId ?? ''}`), 'write', async ({ db }) => {
    const asset = await assetOf(db, assetId)
    await must(db.from('mkt_assets').update({ favorite: !asset.favorite }).eq('id', asset.id).select('id'), 'favourite')
  })
}

/** The checklist and note as the form has them. Every review button saves these along with what it does. */
function review(form: FormData): { compliance: Record<string, boolean>; review_note: string | null } {
  const ticked = new Set(many(form, 'check'))
  return { compliance: Object.fromEntries(COMPLIANCE_CHECKLIST.map(([key]) => [key, ticked.has(key)])), review_note: nullable(form, 'review_note') }
}

/**
 * The database takes an approval away when something that was approved
 * changes (0039, app.mkt_asset_integrity). Say so, rather than report the
 * step as if the approval still stood.
 */
function lostApproval(before: Asset, after: string | undefined): string | null {
  if ((before.status === 'approved' || before.status === 'ready') && after === 'draft') {
    return 'Saved. Something that was approved changed (the checklist, rights, patient details, kind or format), so this creative is a draft again and needs approval again. The change is in its approval history.'
  }
  return null
}

async function reviewStep(
  form: FormData,
  permission: 'write' | 'approve',
  step: (asset: Asset, r: ReturnType<typeof review>, userId: string) => { patch: Record<string, unknown>; action: string; ok: string; task?: 'open' | 'close'; keepReview?: boolean },
) {
  const assetId = id(form, 'id')
  await run(`/marketing/library/${assetId ?? ''}#review`, permission, async ({ db, session }) => {
    const asset = await assetOf(db, assetId)
    const r = review(form)
    const { patch, action, ok: done, task, keepReview } = step(asset, r, session.id)
    // An archived asset's checklist is shown locked, so its form posts no boxes; restoring must not read that as "nothing ticked".
    const saved = (await must(db.from('mkt_assets').update({ ...(keepReview ? {} : r), ...patch }).eq('id', asset.id).select('id, status'), 'asset')) as { status: string }[]
    const ok = lostApproval(asset, saved[0]?.status) ?? done
    const key = `asset-review:${asset.id}:${asset.version}`
    if (task === 'open') {
      const { error } = await db.from('mkt_tasks').insert({
        client_id: asset.client_id, title: `Review asset ${asset.code ?? asset.title} (v${asset.version})`, kind: 'review', category: 'review',
        entity_type: 'asset', entity_id: asset.id, dedupe_key: key,
      })
      if (error && error.code !== '23505') throw new Error(`review task: ${error.message}`)
    }
    if (task === 'close') {
      await db.from('mkt_tasks').update({ status: 'done', completed_at: now() }).eq('dedupe_key', key).in('status', ['todo', 'doing', 'in_review'])
    }
    await log(db, action, { type: 'asset', id: asset.id, clientId: asset.client_id }, { version: asset.version, ticked: Object.values(r.compliance).filter(Boolean).length })
    return { ok }
  })
}

export async function saveAssetReview(form: FormData) {
  await reviewStep(form, 'write', () => ({ patch: {}, action: 'asset.checklist_saved', ok: 'Checklist saved.' }))
}

export async function sendAssetForReview(form: FormData) {
  await reviewStep(form, 'write', (asset) => {
    if (asset.status !== 'draft' && asset.status !== 'revision_requested') throw new MarketingError('Only a draft, or an asset whose revision was requested, is sent for review.')
    return { patch: { status: 'in_review' }, action: 'asset.sent_for_review', ok: 'Sent for review. A review task was created.', task: 'open' }
  })
}

export async function requestAssetRevision(form: FormData) {
  await reviewStep(form, 'write', (asset, r) => {
    if (asset.status === 'archived') throw new MarketingError('An archived asset is not reviewed. Restore it first.')
    if (!r.review_note) throw new MarketingError('Say what has to change in the review note before requesting a revision.')
    return { patch: { status: 'revision_requested', approved_by: null }, action: 'asset.revision_requested', ok: 'Revision requested.', task: 'close' }
  })
}

export async function approveAsset(form: FormData) {
  await reviewStep(form, 'approve', (asset, r, userId) => {
    if (asset.status === 'archived') throw new MarketingError('An archived asset is not approved. Restore it first.')
    const open = COMPLIANCE_CHECKLIST.filter(([key]) => !r.compliance[key])
    if (open.length) throw new MarketingError(`Approval needs every checklist item ticked. Still open: ${open.map(([, label]) => label).join('; ')}.`)
    // The database refuses these two as well; saying it here names the place to fix it.
    if (!asset.rights_confirmed) throw new MarketingError('Usage rights are not confirmed for this asset. Confirm them under "Edit details" first.')
    if (asset.contains_patient && !asset.patient_consent_ref?.trim()) throw new MarketingError('This asset shows an identifiable patient and has no consent reference. Add it under "Edit details" first.')
    return { patch: { status: 'approved', approved_by: userId }, action: 'asset.approved', ok: 'Approved.', task: 'close' }
  })
}

export async function markAssetReady(form: FormData) {
  await reviewStep(form, 'approve', (asset) => {
    if (asset.status !== 'approved') throw new MarketingError('Only an approved asset is marked ready to publish.')
    return { patch: { status: 'ready' }, action: 'asset.ready', ok: 'Marked ready to publish. That is not the same as published: publishing is recorded on the ad.' }
  })
}

export async function archiveAsset(form: FormData) {
  await reviewStep(form, 'write', () => ({ patch: { status: 'archived', approved_by: null }, action: 'asset.archived', ok: 'Archived. The file and its history are kept.', task: 'close' }))
}

export async function restoreAsset(form: FormData) {
  await reviewStep(form, 'write', (asset) => {
    if (asset.status !== 'archived') throw new MarketingError('Only an archived asset is restored.')
    return { patch: { status: 'draft', approved_by: null }, action: 'asset.restored', ok: 'Restored as a draft.', keepReview: true }
  })
}

export async function commentOnAsset(form: FormData) {
  const assetId = id(form, 'id')
  await run(`/marketing/library/${assetId ?? ''}#comments`, 'write', async ({ db }) => {
    const asset = await assetOf(db, assetId)
    const body = text(form, 'body')
    if (!body) throw new MarketingError('Write the comment first.')
    await must(db.from('mkt_comments').insert({ entity_type: 'asset', entity_id: asset.id, body: body.slice(0, 4000) }), 'comment')
    await log(db, 'asset.commented', { type: 'asset', id: asset.id, clientId: asset.client_id })
  })
}
