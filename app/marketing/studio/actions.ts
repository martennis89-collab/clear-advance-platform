'use server'

import { flag, nullable, run, safeBack, text } from '@/lib/marketing/actions'
import { BRIEF_SECTIONS } from '@/lib/marketing/brief'
import { MarketingError, briefHold, createBrief, editBrief, log, must, type Db } from '@/lib/marketing/service'
import { FORMATS, type Brief, type Offer } from '@/lib/marketing/types'
import { checkGeneration, generationProviderFromEnv, requestGeneration } from '@/lib/marketing/integrations/higgsfield'

/**
 * The Creative Studio's writes. A brief is assembled from records by
 * `createBrief`; nothing here writes brand instructions, claims or a prompt of
 * its own. Every action runs as the signed-in member of staff, so row level
 * security and the approval trigger on mkt_briefs are what permit it.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const id = (form: FormData, name: string): string | null => {
  const value = text(form, name)
  return UUID.test(value) ? value : null
}

export async function createBriefAction(form: FormData) {
  await run(safeBack(text(form, 'back'), '/marketing/studio'), 'write', async ({ db, can }) => {
    const clientId = id(form, 'client_id')
    const clientTreatmentId = id(form, 'client_treatment_id')
    const conceptId = id(form, 'concept_id')
    if (!clientId || !clientTreatmentId || !conceptId) throw new MarketingError('Choose a client, a treatment and a concept.')
    const format = text(form, 'format')
    if (!FORMATS[format]) throw new MarketingError('Choose a format.')
    const level = Number(text(form, 'awareness'))
    const awareness = Number.isInteger(level) && level >= 1 && level <= 5 ? level : null

    // The builder disables offers that are not approved; the form can still be posted by hand, so the rule is checked here.
    const offerId = id(form, 'offer_id')
    if (offerId) {
      const offer = (await must(db.from('mkt_offers').select('status, client_id').eq('id', offerId).maybeSingle(), 'offer')) as Pick<Offer, 'status' | 'client_id'> | null
      if (!offer || offer.client_id !== clientId) throw new MarketingError('That offer belongs to another client.')
      if (offer.status !== 'approved') throw new MarketingError('Only an approved offer can go into a brief. Approve it on the client page first, or leave the offer empty.')
    }

    const hookText = text(form, 'hook_text')
    const brief = await createBrief(db, {
      clientId, clientTreatmentId, conceptId,
      angleId: id(form, 'angle_id'),
      // Typed wording wins over a chosen hook, and a brief with typed wording is not named after a hook it does not use.
      hookId: hookText ? null : id(form, 'hook_id'),
      hookText: hookText || undefined,
      offerId,
      personaCode: nullable(form, 'persona'), motivationCode: nullable(form, 'motivation'), objectionCode: nullable(form, 'objection'),
      awareness, format, cta: text(form, 'cta'), visualDirection: text(form, 'visual_direction'),
      objective: text(form, 'objective') || 'Qualified consultation enquiries',
      acknowledgeHeld: flag(form, 'acknowledge_held'), canApprove: can('approve'),
    })
    return { to: `/marketing/studio/${brief.id}`, ok: `Brief ${brief.code} created as a draft.` }
  })
}

async function briefOf(db: Db, briefId: string | null): Promise<Brief> {
  const brief = briefId ? ((await must(db.from('mkt_briefs').select('*').eq('id', briefId).maybeSingle(), 'brief')) as unknown as Brief | null) : null
  if (!brief) throw new MarketingError('That brief does not exist.')
  return brief
}

export async function saveBriefAction(form: FormData) {
  const briefId = id(form, 'id')
  await run(`/marketing/studio/${briefId ?? ''}`, 'write', async ({ db }) => {
    const brief = await briefOf(db, briefId)
    if (brief.status === 'archived') throw new MarketingError('An archived brief is not edited. Restore it first.')
    // Sections the form does not carry are kept as they are, so an older form never empties a newer section.
    const content: Record<string, string> = { ...brief.content }
    for (const [key] of BRIEF_SECTIONS) {
      if (form.has(`s_${key}`)) content[key] = String(form.get(`s_${key}`) ?? '').replace(/\r\n/g, '\n').trim()
    }
    const regenerate = flag(form, 'regenerate')
    const prompt = String(form.get('prompt') ?? '').replace(/\r\n/g, '\n').trim()
    const saved = await editBrief(db, brief.id, content, regenerate, regenerate ? undefined : prompt || undefined)
    if (saved.version === brief.version) return { ok: 'Nothing was changed.' }
    return { ok: `Saved as version ${saved.version}.${brief.status !== 'draft' ? ' The brief is a draft again and needs review.' : ''}` }
  })
}

export async function sendBriefForReview(form: FormData) {
  const briefId = id(form, 'id')
  await run(`/marketing/studio/${briefId ?? ''}`, 'write', async ({ db }) => {
    const brief = await briefOf(db, briefId)
    if (brief.status !== 'draft') throw new MarketingError('Only a draft is sent for review.')
    await must(db.from('mkt_briefs').update({ status: 'in_review', updated_at: new Date().toISOString() }).eq('id', brief.id).select(), 'brief')
    // One review task per version: sending the same version twice does not make a second task.
    const { error } = await db.from('mkt_tasks').insert({
      client_id: brief.client_id, title: `Review brief ${brief.code} (v${brief.version})`, kind: 'review', category: 'review',
      entity_type: 'brief', entity_id: brief.id, dedupe_key: `brief-review:${brief.id}:${brief.version}`,
    })
    if (error && error.code !== '23505') throw new Error(`review task: ${error.message}`)
    await log(db, 'brief.sent_for_review', { type: 'brief', id: brief.id, clientId: brief.client_id }, { version: brief.version })
    return { ok: 'Sent for review. A review task was created.' }
  })
}

export async function approveBrief(form: FormData) {
  const briefId = id(form, 'id')
  await run(`/marketing/studio/${briefId ?? ''}`, 'approve', async ({ db, session }) => {
    const brief = await briefOf(db, briefId)
    if (brief.status === 'archived') throw new MarketingError('An archived brief is not approved. Restore it first.')
    if (brief.status === 'approved') return
    // A brief written for a held concept waits for the fact to be verified, or for a person to decide applicability with a reason.
    const hold = await briefHold(db, brief)
    if (hold) throw new MarketingError(`This brief is held: ${hold}. Verify the fact on the client's Profile tab, or decide applicability with a reason on the client's Matrix tab, then approve.`)
    await must(db.from('mkt_briefs').update({ status: 'approved', approved_by: session.id, updated_at: new Date().toISOString() }).eq('id', brief.id).select(), 'brief')
    await db.from('mkt_tasks').update({ status: 'done', completed_at: new Date().toISOString() })
      .eq('dedupe_key', `brief-review:${brief.id}:${brief.version}`).in('status', ['todo', 'doing', 'in_review'])
    await log(db, 'brief.approved', { type: 'brief', id: brief.id, clientId: brief.client_id }, { version: brief.version })
    return { ok: `Version ${brief.version} approved.` }
  })
}

export async function returnBriefToDraft(form: FormData) {
  const briefId = id(form, 'id')
  await run(`/marketing/studio/${briefId ?? ''}`, 'write', async ({ db }) => {
    const brief = await briefOf(db, briefId)
    if (brief.status === 'draft') return
    await must(db.from('mkt_briefs').update({ status: 'draft', approved_by: null, updated_at: new Date().toISOString() }).eq('id', brief.id).select(), 'brief')
    await log(db, 'brief.returned_to_draft', { type: 'brief', id: brief.id, clientId: brief.client_id }, { from: brief.status })
    return { ok: 'The brief is a draft again.' }
  })
}

export async function archiveBrief(form: FormData) {
  const briefId = id(form, 'id')
  await run(`/marketing/studio/${briefId ?? ''}`, 'write', async ({ db }) => {
    const brief = await briefOf(db, briefId)
    if (brief.status === 'archived') return
    await must(db.from('mkt_briefs').update({ status: 'archived', approved_by: null, updated_at: new Date().toISOString() }).eq('id', brief.id).select(), 'brief')
    await log(db, 'brief.archived', { type: 'brief', id: brief.id, clientId: brief.client_id }, { from: brief.status })
    return { ok: 'Archived. Its assets and history are kept.' }
  })
}

export async function commentOnBrief(form: FormData) {
  const briefId = id(form, 'id')
  await run(`/marketing/studio/${briefId ?? ''}#comments`, 'write', async ({ db }) => {
    const brief = await briefOf(db, briefId)
    const body = text(form, 'body')
    if (!body) throw new MarketingError('Write the comment first.')
    await must(db.from('mkt_comments').insert({ entity_type: 'brief', entity_id: brief.id, body: body.slice(0, 4000) }), 'comment')
    await log(db, 'brief.commented', { type: 'brief', id: brief.id, clientId: brief.client_id })
  })
}

// ------------------------------------------------------------ Higgsfield
// A person asks; nothing polls in the background. Each request spends credits
// on the Higgsfield API account, so it is one click, one request, never retried.

export async function generateWithHiggsfield(form: FormData) {
  const briefId = id(form, 'id')
  await run(`/marketing/studio/${briefId ?? ''}#higgsfield`, 'write', async ({ db }) => {
    const brief = await briefOf(db, briefId)
    const ready = generationProviderFromEnv()
    if (!ready.provider) throw new MarketingError(`Generation through Higgsfield is not configured. ${ready.reason}`)
    if (['video_9x16', 'doctor_video', 'ugc_video', 'animated_type', 'clinic_footage'].includes(brief.format)) {
      throw new MarketingError('This brief is for video. Video generation through the API is not offered; use the manual workflow below.')
    }
    const job = await requestGeneration(db, ready.provider, brief, { secrets: ready.secrets })
    return { ok: job.status === 'failed' ? `Higgsfield took the request but reports it failed. ${job.error ?? ''}`.trim() : 'Sent to Higgsfield. Use "Check status" in a minute; nothing updates by itself.' }
  })
}

export async function checkHiggsfieldJob(form: FormData) {
  const briefId = id(form, 'id')
  const jobId = id(form, 'job_id')
  await run(`/marketing/studio/${briefId ?? ''}#higgsfield`, 'write', async ({ db }) => {
    if (!jobId) throw new MarketingError('Choose a generation job.')
    const ready = generationProviderFromEnv()
    if (!ready.provider) throw new MarketingError(`Generation through Higgsfield is not configured. ${ready.reason}`)
    // The private library bucket, written as the signed-in member of staff, like a manual upload.
    const store = async (path: string, bytes: Uint8Array, mime: string) => {
      const { error } = await db.storage.from('marketing-assets').upload(path, bytes, { contentType: mime, upsert: false })
      if (error) throw new MarketingError('The finished file could not be saved to the library. Check that storage is set up (Integrations > Object storage).')
    }
    const result = await checkGeneration(db, ready.provider, jobId, store, { secrets: ready.secrets })
    if (result.asset) {
      return { ok: result.duplicate ? 'Finished. The same file was already in the library, so it was linked rather than stored twice.' : 'Finished. The file is in the library as a draft linked to this brief. Send it for review from its page.' }
    }
    const s = result.job.status
    if (s === 'failed' || s === 'cancelled') throw new MarketingError(result.job.error ?? `The job ended as ${s}.`)
    return { ok: s === 'succeeded' ? 'This job already has its file.' : `Still ${s === 'running' ? 'running' : 'queued'} at Higgsfield. Check again shortly.` }
  })
}
