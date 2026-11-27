'use server'

import { run, text } from '@/lib/marketing/actions'
import { aiFromEnv, validModel } from '@/lib/marketing/ai/provider'
import { ask, createDraftFromMessage, loadModelOverride } from '@/lib/marketing/ai/strategist'
import { MarketingError, log } from '@/lib/marketing/service'
import { buildReportContent } from '../reports/build'

/**
 * The strategist's actions: ask, turn one proposed draft into a record, and
 * (for an admin) choose the model.
 *
 * Asking writes the exchange to the asker's own conversation and nothing else.
 * Creating a draft is the only way anything a model proposed becomes a record,
 * and it is a person doing it: this runs as them, under their permissions and
 * row level security, creates the draft-state record(s) one proposal
 * describes, and logs that it was an AI proposal a named person approved. The
 * model is not called here and has no way to call this.
 */

const BACK = '/marketing/strategist'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function askStrategist(form: FormData) {
  const given = text(form, 'conversation_id')
  const conversationId = UUID.test(given) ? given : crypto.randomUUID()
  await run(`${BACK}?c=${conversationId}`, null, async ({ db, session, can }) => {
    // A read-only reviewer may read records; spending on a model call is for people who can write.
    const provider = can('write') ? aiFromEnv(process.env, await loadModelOverride(db)) : null
    await ask(db, provider, text(form, 'question'), conversationId, { id: session.id })
    return { to: `${BACK}?c=${conversationId}#latest` }
  })
}

export async function createDraft(form: FormData) {
  const conversationId = text(form, 'conversation_id')
  await run(UUID.test(conversationId) ? `${BACK}?c=${conversationId}` : BACK, 'write', async ({ db, session }) => {
    const messageId = text(form, 'message_id')
    const index = Number(text(form, 'index'))
    if (!UUID.test(messageId) || !Number.isInteger(index) || index < 0 || index > 9) throw new MarketingError('That draft does not exist.')
    const result = await createDraftFromMessage(db, messageId, index, { id: session.id }, { today: new Date().toISOString().slice(0, 10), buildReport: buildReportContent })
    const what = result.created.count && result.created.count > 1 ? `${result.created.count} records` : 'a draft'
    return {
      ok: result.already
        ? `That draft was already created. Nothing new was made.`
        : `Created ${what} from "${result.title.slice(0, 80)}". It is a draft; review it where it lives.`,
      to: `${BACK}?c=${conversationId}#latest`,
    }
  })
}

/** An admin's choice of model, stored without any credential. Empty clears it and the environment decides again. */
export async function setAiModel(form: FormData) {
  await run(BACK, 'admin', async ({ db }) => {
    const raw = text(form, 'ai_model')
    const model = raw ? validModel(raw) : null
    if (raw && !model) throw new MarketingError('That is not a model name. Use lower-case letters, digits, dots and dashes, for example claude-opus-5-5.')
    const { error } = await db.from('mkt_settings').update({ ai_model: model }).eq('id', true).select('id')
    if (error) {
      if (error.code === '42703' || error.code === 'PGRST204') throw new MarketingError('The model override needs migration 0039 to be applied first.')
      if (error.code === '42501') throw new MarketingError('You do not have permission to do that.')
      throw new Error(`settings: ${error.message}`)
    }
    await log(db, 'settings.ai_model', { type: 'settings' }, { model: model ?? null })
    return { ok: model ? `The strategist now uses ${model}.` : 'The override was cleared; the environment decides the model.' }
  })
}
