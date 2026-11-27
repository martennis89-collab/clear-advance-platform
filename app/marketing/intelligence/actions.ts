'use server'

import { lines, nullable, run, text } from '@/lib/marketing/actions'
import { MarketingError, log, must, saveVersion, type Db } from '@/lib/marketing/service'
import { EVIDENCE_CLASSES, KNOWLEDGE_CATEGORIES, type Knowledge } from '@/lib/marketing/types'

/**
 * Master knowledge: what the agency holds to be true about marketing, and how
 * sure it is. Three things are kept here that the screens rely on.
 *
 * Every edit is a version, and the version row holds both what the item said
 * before and what it says now - so history is complete even for an item that
 * was loaded with the library and never had a first version written.
 *
 * Approval is of a text. An approved item that is edited is a draft again:
 * nobody's approval is carried over to words they did not read.
 *
 * Who may approve is decided by the database (mkt_guard_approval); the
 * permission asked for here only saves a refusal from being a surprise.
 */

const FIELDS = ['title', 'body', 'category', 'tags', 'source', 'source_url', 'evidence_class', 'confidence', 'treatments', 'markets', 'related'] as const
type Fields = Pick<Knowledge, (typeof FIELDS)[number]>

const pick = (row: Knowledge): Fields => Object.fromEntries(FIELDS.map((f) => [f, row[f]])) as unknown as Fields

function read(form: FormData): Fields {
  const title = text(form, 'title')
  if (!title) throw new MarketingError('Give the item a title.')
  const category = text(form, 'category')
  if (!(KNOWLEDGE_CATEGORIES as readonly string[]).includes(category)) throw new MarketingError('Choose a category.')
  const evidence_class = text(form, 'evidence_class')
  if (!(evidence_class in EVIDENCE_CLASSES)) throw new MarketingError('Say what kind of claim this is.')
  const confidence = text(form, 'confidence')
  if (!['low', 'medium', 'high'].includes(confidence)) throw new MarketingError('Choose a confidence.')
  const source_url = nullable(form, 'source_url')
  if (source_url && !/^https?:\/\//i.test(source_url)) throw new MarketingError('The source link must start with http:// or https://.')
  // A claim about what a platform requires or documents is only as good as where it can be checked.
  if ((evidence_class === 'platform_requirement' || evidence_class === 'official_documentation') && !source_url && !nullable(form, 'source')) {
    throw new MarketingError('A platform requirement or official documentation needs its source, so it can be checked.')
  }
  return {
    title, body: text(form, 'body'), category, tags: lines(form, 'tags'), source: nullable(form, 'source'), source_url,
    evidence_class: evidence_class as Knowledge['evidence_class'], confidence: confidence as Knowledge['confidence'],
    treatments: lines(form, 'treatments').map((t) => t.toUpperCase()), markets: lines(form, 'markets'),
    // Codes are matched as written: library codes are not all upper case.
    related: lines(form, 'related'),
  }
}

async function load(db: Db, id: string): Promise<Knowledge> {
  const row = (await must(db.from('mkt_knowledge').select('*').eq('id', id).maybeSingle(), 'knowledge')) as unknown as Knowledge | null
  if (!row) throw new MarketingError('That item does not exist.')
  return row
}

/** Write the next version: the row, then its history. An approved item goes back to draft. */
async function writeVersion(db: Db, row: Knowledge, next: Fields, note: string): Promise<number> {
  const version = row.version + 1
  const wasApproved = row.status === 'approved'
  await must(db.from('mkt_knowledge').update({
    ...next, version, updated_at: new Date().toISOString(),
    ...(wasApproved ? { status: 'draft', approved_by: null } : {}),
  }).eq('id', row.id).eq('version', row.version).select().single(), 'knowledge')
  await saveVersion(db, 'knowledge', row.id, version, { fields: next, previous: pick(row) }, note)
  return version
}

export async function createKnowledge(form: FormData) {
  await run('/marketing/intelligence/new', 'write', async ({ db }) => {
    const code = text(form, 'code').toUpperCase()
    if (!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(code)) throw new MarketingError('The code is 2-40 capital letters, digits and hyphens, for example OFFER-CLARITY.')
    const fields = read(form)
    const row = (await must(db.from('mkt_knowledge').insert({ code, ...fields, status: 'draft' }).select().single(), 'knowledge')) as unknown as Knowledge
    await saveVersion(db, 'knowledge', row.id, 1, { fields, previous: null }, 'Created')
    await log(db, 'knowledge.created', { type: 'knowledge', id: row.id }, { code, evidence_class: fields.evidence_class })
    return { to: `/marketing/intelligence/${row.id}`, ok: 'Saved as a draft. It is not master intelligence until it is approved.' }
  })
}

export async function saveKnowledge(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/intelligence/${id}`, 'write', async ({ db }) => {
    const row = await load(db, id)
    const next = read(form)
    if (JSON.stringify(next) === JSON.stringify(pick(row))) return { ok: 'Nothing was changed.' }
    const version = await writeVersion(db, row, next, text(form, 'note').slice(0, 200) || 'Edited')
    await log(db, 'knowledge.edited', { type: 'knowledge', id }, { code: row.code, version, was_approved: row.status === 'approved' })
    return { ok: row.status === 'approved' ? `Saved as version ${version}. The item is a draft again and needs approval.` : `Saved as version ${version}.` }
  })
}

/** Rollback never rewrites history: the old text becomes a new version on top. */
export async function restoreKnowledge(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/intelligence/${id}`, 'write', async ({ db }) => {
    const row = await load(db, id)
    const wanted = Number(text(form, 'version'))
    if (!Number.isInteger(wanted) || wanted < 1 || wanted >= row.version) throw new MarketingError('Choose an earlier version to restore.')
    const rows = (await must(db.from('mkt_versions').select('version, snapshot').eq('entity_type', 'knowledge').eq('entity_id', id).in('version', [wanted, wanted + 1]), 'versions')) as { version: number; snapshot: { fields?: Fields; previous?: Fields | null } }[] | null
    // A version with no row of its own (loaded with the library) is what the next version recorded as "previous".
    const old = rows?.find((r) => r.version === wanted)?.snapshot.fields ?? rows?.find((r) => r.version === wanted + 1)?.snapshot.previous
    if (!old) throw new MarketingError(`Version ${wanted} was not recorded, so it cannot be restored.`)
    const next = { ...pick(row), ...old }
    if (JSON.stringify(next) === JSON.stringify(pick(row))) return { ok: `The item already reads as version ${wanted} did.` }
    const version = await writeVersion(db, row, next, `Restored from version ${wanted}`)
    await log(db, 'knowledge.restored', { type: 'knowledge', id }, { code: row.code, version, from: wanted })
    return { ok: `Version ${wanted} restored as version ${version}.${row.status === 'approved' ? ' The item is a draft again and needs approval.' : ''}` }
  })
}

export async function sendKnowledgeForReview(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/intelligence/${id}`, 'write', async ({ db }) => {
    const row = await load(db, id)
    if (row.status !== 'draft') throw new MarketingError('Only a draft can be sent for review.')
    if (!row.body.trim()) throw new MarketingError('Write the item before sending it for review.')
    await must(db.from('mkt_knowledge').update({ status: 'in_review', updated_at: new Date().toISOString() }).eq('id', id).select(), 'knowledge')
    await log(db, 'knowledge.sent_for_review', { type: 'knowledge', id }, { code: row.code, version: row.version })
    return { ok: 'Sent for review.' }
  })
}

export async function approveKnowledge(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/intelligence/${id}`, 'publish_master', async ({ db, session }) => {
    const row = await load(db, id)
    if (row.status === 'archived') throw new MarketingError('Restore the item before approving it.')
    if (row.status === 'approved') return
    // The reviewer approves the version they were shown; an edit made meanwhile is not approved with it.
    if (String(row.version) !== text(form, 'version')) throw new MarketingError('The item was edited while you were reading it. Read the current version, then approve.')
    await must(db.from('mkt_knowledge').update({
      status: 'approved', approved_by: session.id, last_reviewed: new Date().toISOString().slice(0, 10), updated_at: new Date().toISOString(),
    }).eq('id', id).eq('version', row.version).select().single(), 'knowledge')
    await log(db, 'knowledge.approved', { type: 'knowledge', id }, { code: row.code, version: row.version })
    return { ok: `Version ${row.version} approved as master intelligence.` }
  })
}

export async function returnKnowledgeToDraft(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/intelligence/${id}`, 'write', async ({ db }) => {
    const row = await load(db, id)
    if (row.status !== 'in_review') throw new MarketingError('Only an item in review can be returned to draft.')
    await must(db.from('mkt_knowledge').update({ status: 'draft', updated_at: new Date().toISOString() }).eq('id', id).select(), 'knowledge')
    await log(db, 'knowledge.returned_to_draft', { type: 'knowledge', id }, { code: row.code })
    return { ok: 'Returned to draft.' }
  })
}

/** Archive, or bring back. A restored item is a draft: its approval ended when it was archived. */
export async function archiveKnowledge(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/intelligence/${id}`, 'write', async ({ db, can }) => {
    const row = await load(db, id)
    const restore = text(form, 'restore') === '1'
    if (restore !== (row.status === 'archived')) return
    // Taking approved intelligence out of use is a master change, as approving it was.
    if (row.status === 'approved' && !can('publish_master')) throw new MarketingError('Archiving an approved item needs the permission to publish master intelligence.')
    await must(db.from('mkt_knowledge').update({ status: restore ? 'draft' : 'archived', approved_by: null, updated_at: new Date().toISOString() }).eq('id', id).select(), 'knowledge')
    await log(db, restore ? 'knowledge.unarchived' : 'knowledge.archived', { type: 'knowledge', id }, { code: row.code })
    return { ok: restore ? 'Restored as a draft.' : 'Archived.' }
  })
}

export async function commentOnKnowledge(form: FormData) {
  const id = text(form, 'id')
  await run(`/marketing/intelligence/${id}#comments`, 'write', async ({ db }) => {
    const body = text(form, 'body').slice(0, 4000)
    if (!body) throw new MarketingError('Write a comment first.')
    await load(db, id)
    await must(db.from('mkt_comments').insert({ entity_type: 'knowledge', entity_id: id, body }), 'comment')
    await log(db, 'knowledge.commented', { type: 'knowledge', id })
  })
}
