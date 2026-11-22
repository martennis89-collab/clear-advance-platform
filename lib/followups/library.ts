/**
 * A clinic's own wording and sequences.
 *
 * The master library is code (templates.ts, sequences.ts). A clinic gets its
 * own copy of each entry, as a draft, and from then on the copy is the
 * clinic's: a new master never overwrites it, and nothing here can publish a
 * template or switch a sequence on by itself. The database refuses those two
 * acts to anyone but an owner (migration 0035); the checks below exist so the
 * refusal comes with a sentence instead of an error code.
 */
import type { L } from './domain'
import { emailProvider, sendingEnabledInEnv, type EmailProvider } from './provider'
import { MASTER_SEQUENCES, masterSteps, taskTitle, type SeqStep } from './sequences'
import { HTTPS, MASTER_TEMPLATES, MASTER_VERSION, SAMPLE_VALUES, masterText, renderHash, renderTemplate, templateErrors, type TemplateText } from './templates'
import { stepsOf, type SequenceVersionRow } from './engine'
import { FollowupError, getOrg, getSettings, globalPaused, insertOnce, must, type Actor, type Db, type OrgInfo, type Settings, type StateRow } from './store'

export interface TemplateRow {
  id: string
  key: string
  name: string
  purpose: string
  locale: string
  master_key: string | null
  master_version: number | null
  status: string
  published_version_id: string | null
  updated_at: string
}
export interface TemplateVersionRow {
  id: string
  template_id: string
  number: number
  subject: string
  preview: string
  body: string
  status: string
  author_user_id: string | null
  approved_by: string | null
  published_at: string | null
  updated_at: string
}
interface SequenceRow {
  id: string
  key: string
  name: string
  purpose: string
  trigger: string
  status: string
  live_version_id: string | null
}

const TEMPLATE_NOT_FOUND: L = { bg: 'Шаблонът не е намерен.', en: 'The template was not found.' }
const SEQUENCE_NOT_FOUND: L = { bg: 'Поредицата не е намерена.', en: 'The sequence was not found.' }

/**
 * Give a clinic its own copies of the master templates and the default
 * sequences. Everything arrives as a draft. Safe to call again - it only adds
 * what is missing, so a master entry added later reaches existing clinics.
 */
export async function provisionClinic(db: Db, orgId: string): Promise<void> {
  const org = await getOrg(db, orgId)
  const templates = await must<TemplateRow[]>(db.from('followup_templates').select('*').eq('organization_id', orgId), 'template read')
  const haveTemplate = new Set((templates ?? []).map((t) => t.key))
  for (const master of MASTER_TEMPLATES) {
    if (haveTemplate.has(master.key)) continue
    const created = await insertOnce(
      db,
      'followup_templates',
      { organization_id: orgId, key: master.key, name: master.name[org.locale], purpose: master.purpose, locale: org.locale, master_key: master.key, master_version: MASTER_VERSION },
      'template write',
    )
    if (!created) continue
    const template = await must<TemplateRow>(
      db.from('followup_templates').select('*').eq('organization_id', orgId).eq('key', master.key).eq('locale', org.locale).maybeSingle(),
      'template read',
    )
    if (!template) continue
    await insertOnce(
      db,
      'followup_template_versions',
      { organization_id: orgId, template_id: template.id, number: 1, ...masterText(master, org.locale) },
      'template version write',
    )
  }

  await relanguage(db, org, templates ?? [])

  const sequences = await must<SequenceRow[]>(db.from('followup_sequences').select('*').eq('organization_id', orgId), 'sequence read')
  await relanguageSequences(db, org, sequences ?? [])
  const haveSequence = new Set((sequences ?? []).map((s) => s.key))
  for (const master of MASTER_SEQUENCES) {
    if (haveSequence.has(master.key)) continue
    const created = await insertOnce(
      db,
      'followup_sequences',
      { organization_id: orgId, key: master.key, name: master.name[org.locale], purpose: master.purpose, trigger: master.trigger, master_key: master.key },
      'sequence write',
    )
    if (!created) continue
    const sequence = await must<SequenceRow>(
      db.from('followup_sequences').select('*').eq('organization_id', orgId).eq('key', master.key).maybeSingle(),
      'sequence read',
    )
    if (!sequence) continue
    await insertOnce(
      db,
      'followup_sequence_versions',
      { organization_id: orgId, sequence_id: sequence.id, number: 1, steps: { steps: masterSteps(master, org.locale), reasons: master.reasons ?? [] }, exits: master.exits },
      'sequence version write',
    )
  }
}

/**
 * A copy nobody has touched follows the clinic's language: a clinic set to
 * English that was given the Bulgarian drafts (or the reverse) gets the same
 * entries in its own language. "Untouched" is strict - never published, one
 * version, still a draft, and word for word the master it started from. A
 * copy the clinic has edited or approved is the clinic's and is left alone.
 */
async function relanguage(db: Db, org: OrgInfo, templates: TemplateRow[]): Promise<void> {
  const other = templates.filter((t) => t.locale !== org.locale && !t.published_version_id)
  if (!other.length) return
  const versions = await versionsOf(db, org.id)
  for (const t of other) {
    const master = MASTER_TEMPLATES.find((m) => m.key === t.master_key)
    const mine = versions.filter((v) => v.template_id === t.id)
    if (!master || mine.length !== 1 || mine[0].status !== 'draft') continue
    const was = masterText(master, t.locale)
    if (mine[0].subject !== was.subject || mine[0].preview !== was.preview || mine[0].body !== was.body) continue
    await must(db.from('followup_template_versions').update(masterText(master, org.locale)).eq('organization_id', org.id).eq('id', mine[0].id), 'template version update')
    const name = t.name === master.name.bg || t.name === master.name.en ? master.name[org.locale] : t.name
    await must(db.from('followup_templates').update({ locale: org.locale, name }).eq('organization_id', org.id).eq('id', t.id), 'template update')
  }
}

/** The same for the task titles of a default sequence that was never switched on or edited into a second version. */
async function relanguageSequences(db: Db, org: OrgInfo, sequences: SequenceRow[]): Promise<void> {
  const fresh = sequences.filter((s) => s.status === 'draft' && !s.live_version_id)
  if (!fresh.length) return
  const versions = (await must<SequenceVersionRow[]>(db.from('followup_sequence_versions').select('*').eq('organization_id', org.id), 'sequence version read')) ?? []
  for (const s of fresh) {
    const mine = versions.filter((v) => v.sequence_id === s.id)
    if (mine.length !== 1 || mine[0].status !== 'draft') continue
    const { steps, reasons } = stepsOf(mine[0])
    const next = steps.map((step) => (step.title ? { ...step, title: taskTitle(step.title, org.locale) } : step))
    if (next.every((step, i) => step.title === steps[i].title)) continue
    await must(db.from('followup_sequence_versions').update({ steps: { steps: next, reasons } }).eq('organization_id', org.id).eq('id', mine[0].id), 'sequence version update')
  }
}

// ------------------------------------------------------------------ templates
async function versionsOf(db: Db, orgId: string, templateId?: string): Promise<TemplateVersionRow[]> {
  let query = db.from('followup_template_versions').select('*').eq('organization_id', orgId)
  if (templateId) query = query.eq('template_id', templateId)
  return (await must<TemplateVersionRow[]>(query.order('number', { ascending: false }), 'template version read')) ?? []
}

export async function listTemplates(db: Db, orgId: string) {
  const templates = (await must<TemplateRow[]>(db.from('followup_templates').select('*').eq('organization_id', orgId).order('key', { ascending: true }), 'template read')) ?? []
  const versions = await versionsOf(db, orgId)
  return templates.map((t) => {
    const mine = versions.filter((v) => v.template_id === t.id)
    const latest = mine[0]
    const published = mine.find((v) => v.id === t.published_version_id) ?? null
    const master = MASTER_TEMPLATES.find((m) => m.key === t.master_key) ?? null
    const shown = published ?? latest
    const text = master ? masterText(master, t.locale) : null
    return {
      id: t.id,
      key: t.key,
      name: t.name,
      purpose: t.purpose,
      status: t.status,
      published: published?.number ?? null,
      draft: latest?.status === 'draft' ? latest.number : null,
      subject: shown?.subject ?? '',
      modified: !!text && !!shown && (shown.subject !== text.subject || shown.body !== text.body || shown.preview !== text.preview),
      masterNewer: !!master && MASTER_VERSION > (t.master_version ?? 0),
    }
  })
}

export async function getTemplate(db: Db, orgId: string, id: string) {
  const template = await must<TemplateRow>(db.from('followup_templates').select('*').eq('organization_id', orgId).eq('id', id).maybeSingle(), 'template read')
  if (!template) throw new FollowupError(TEMPLATE_NOT_FOUND)
  const versions = await versionsOf(db, orgId, id)
  const master = MASTER_TEMPLATES.find((m) => m.key === template.master_key) ?? null
  return { template, versions, latest: versions[0] ?? null, master }
}

/**
 * Save wording as a draft. A published version is never edited: the first
 * change after publishing starts a new draft, and live sends are unaffected.
 */
export async function saveTemplateDraft(db: Db, orgId: string, id: string, text: TemplateText & { name?: string }, nowIso: string): Promise<number> {
  const { template, latest } = await getTemplate(db, orgId, id)
  const row = { subject: text.subject.slice(0, 200), preview: text.preview.slice(0, 200), body: text.body.slice(0, 6000), updated_at: nowIso }
  if (text.name?.trim()) {
    await must(db.from('followup_templates').update({ name: text.name.trim().slice(0, 120), updated_at: nowIso }).eq('organization_id', orgId).eq('id', template.id), 'template update')
  }
  if (latest?.status === 'draft') {
    await must(db.from('followup_template_versions').update(row).eq('organization_id', orgId).eq('id', latest.id), 'template version update')
    return latest.number
  }
  const number = (latest?.number ?? 0) + 1
  await must(db.from('followup_template_versions').insert({ organization_id: orgId, template_id: template.id, number, ...row }), 'template version write')
  return number
}

/**
 * Publish the draft: the clinic's approval of the exact wording. Refused while
 * the template has errors. Earlier versions stay on file.
 */
export async function publishTemplate(db: Db, orgId: string, id: string, actor: Actor, nowIso: string): Promise<number> {
  const { template, latest, versions } = await getTemplate(db, orgId, id)
  if (!latest || latest.status !== 'draft') throw new FollowupError({ bg: 'Няма чернова за публикуване.', en: 'There is no draft to publish.' })
  const errors = templateErrors(latest, template.purpose)
  if (errors.length) throw new FollowupError(errors[0])
  for (const v of versions.filter((x) => x.status === 'published')) {
    await must(db.from('followup_template_versions').update({ status: 'retired', updated_at: nowIso }).eq('organization_id', orgId).eq('id', v.id), 'template version retire')
  }
  await must(
    db.from('followup_template_versions').update({ status: 'published', approved_by: actor.userId, published_at: nowIso, updated_at: nowIso }).eq('organization_id', orgId).eq('id', latest.id),
    'template publish',
  )
  await must(db.from('followup_templates').update({ published_version_id: latest.id, updated_at: nowIso }).eq('organization_id', orgId).eq('id', template.id), 'template publish')
  return latest.number
}

/** Start a new draft from an earlier version, or from the current master. History is never rewritten. */
export async function draftFrom(db: Db, orgId: string, id: string, from: { versionId?: string; master?: boolean }, nowIso: string): Promise<number> {
  const { template, versions, master } = await getTemplate(db, orgId, id)
  let source: TemplateText
  if (from.master) {
    if (!master) throw new FollowupError({ bg: 'Този шаблон няма изходен образец.', en: 'This template has no master to restore.' })
    source = masterText(master, template.locale)
    await must(db.from('followup_templates').update({ master_version: MASTER_VERSION, updated_at: nowIso }).eq('organization_id', orgId).eq('id', template.id), 'template update')
  } else {
    const version = versions.find((v) => v.id === from.versionId)
    if (!version) throw new FollowupError(TEMPLATE_NOT_FOUND)
    source = { subject: version.subject, preview: version.preview, body: version.body }
  }
  return saveTemplateDraft(db, orgId, id, source, nowIso)
}

/** The colour and footer a clinic's messages are dressed in. */
export const dressing = (settings: Settings | null) => ({ brandColor: settings?.brand.color, footer: settings?.brand.footer })

export const senderName = (org: OrgInfo, settings: Settings | null): string =>
  settings?.sender_name?.trim() || (org.locale === 'en' ? `The team at ${org.name}` : `Екипът на ${org.name}`)

/**
 * The tag values of one lead, from this clinic's own records only. A value
 * that does not exist is left out - never made up - and the renderer then
 * reports the tag as missing.
 */
export function tagValues(
  org: OrgInfo,
  settings: Settings | null,
  row: StateRow,
  contact: { name: string } | null,
  unsubscribeToken: string | null,
): Record<string, string> {
  const out: Record<string, string> = { 'clinic.name': org.name, 'sender.display_name': senderName(org, settings) }
  const put = (key: string, value: unknown) => {
    if (typeof value === 'string' && value.trim()) out[key] = value.trim()
  }
  // Only the given name, as in lib/patient-email.ts.
  put('patient.first_name', contact?.name.trim().split(/\s+/)[0])
  put('clinic.phone', settings?.brand.phone)
  put('clinic.email', settings?.brand.email)
  put('clinic.address', settings?.brand.address)
  put('clinic.website_url', settings?.links.website)
  put('clinic.booking_url', settings?.links.booking)
  put('finance.options_url', settings?.links.finance)
  put('reschedule.url', settings?.links.reschedule)
  put('reply.email', org.patient_email_reply_to)
  put('service.display_name', row.service)

  const intl = org.locale === 'en' ? 'en-GB' : 'bg-BG'
  const day = (iso: string) => new Intl.DateTimeFormat(intl, { day: 'numeric', month: 'long', year: 'numeric', timeZone: org.timezone }).format(new Date(iso))
  const time = (iso: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: org.timezone }).format(new Date(iso))
  if (row.appointment_at && row.appointment_status === 'scheduled' && row.stage === 'consultation_booked') {
    out['appointment.date'] = day(row.appointment_at)
    out['appointment.time'] = time(row.appointment_at)
  }
  if (row.appointment_at && row.appointment_status === 'attended') out['consultation.date'] = day(row.appointment_at)

  // Without a public https address for this application there is no link to
  // offer, and a marketing message - which must carry one - is not sent.
  const base = (process.env.APP_BASE_URL ?? '').replace(/\/+$/, '')
  if (unsubscribeToken && HTTPS.test(base)) out['unsubscribe.url'] = `${base}/u/${unsubscribeToken}`
  return out
}

/**
 * Send a test to the signed-in member of staff only - never to a patient - with
 * a banner that says it is a test and example values in every tag. It passes
 * the same switches as a real message: with any of them off, nothing is sent.
 */
export async function sendTest(
  db: Db,
  orgId: string,
  templateId: string,
  user: { id: string; email: string | null },
  nowIso: string,
  provider: EmailProvider | null = emailProvider(),
  envOn: boolean = sendingEnabledInEnv(),
): Promise<string> {
  const { template, latest } = await getTemplate(db, orgId, templateId)
  if (!latest) throw new FollowupError(TEMPLATE_NOT_FOUND)
  if (!user.email) throw new FollowupError({ bg: 'Вашият профил няма имейл адрес.', en: 'Your account has no e-mail address.' })
  const org = await getOrg(db, orgId)
  const settings = await getSettings(db, orgId)
  if (!envOn || !provider || (await globalPaused(db)) || !settings?.sending_enabled || settings.paused || !org.patient_email_from) {
    throw new FollowupError({
      bg: 'Изпращането не е включено за тази клиника, затова тестът не е изпратен. Прегледът вдясно показва как ще изглежда съобщението.',
      en: 'Sending is not switched on for this clinic, so the test was not sent. The preview shows how the message will look.',
    })
  }
  const rendered = renderTemplate(
    latest,
    { ...SAMPLE_VALUES, 'clinic.name': org.name, 'sender.display_name': senderName(org, settings) },
    { ...dressing(settings), testBanner: 'ТЕСТ · TEST — не е изпратено на пациент / not sent to a patient' },
  )
  const subject = `[ТЕСТ] ${rendered.subject}`
  const key = `test:${templateId}:${latest.number}:${user.id}:${nowIso}`
  const sent = await provider.send({ to: user.email, from: org.patient_email_from, reply_to: org.patient_email_reply_to, subject, html: rendered.html, text: rendered.text }, key)
  await must(
    db.from('followup_messages').insert({
      organization_id: orgId,
      lead_id: null,
      action_id: null,
      purpose: template.purpose,
      template_version_id: latest.id,
      to_address: user.email,
      from_address: org.patient_email_from,
      reply_to: org.patient_email_reply_to,
      subject,
      body_html: rendered.html,
      body_text: rendered.text,
      render_hash: renderHash(rendered),
      provider: provider.id,
      provider_id: sent.provider_id,
      state: 'sent',
      is_test: true,
      idem_key: key,
      sent_by: user.id,
    }),
    'test message write',
  )
  return user.email
}

// ------------------------------------------------------------------ sequences
export type Blocker = L

/** What stands between a sequence and being switched on. Empty means it can go live. */
export function activationBlockers(
  sequence: Pick<SequenceRow, 'purpose'>,
  steps: SeqStep[],
  org: OrgInfo,
  settings: Settings | null,
  templates: TemplateRow[],
): Blocker[] {
  const out: Blocker[] = []
  const sends = steps.filter((s) => s.kind === 'send')
  if (!sends.length) return out
  if (!settings?.sending_enabled) out.push({ bg: 'Изпращането на имейли не е включено за тази клиника.', en: 'E-mail sending is not switched on for this clinic.' })
  if (!org.patient_email_from) out.push({ bg: 'Няма потвърден адрес на подател.', en: 'There is no confirmed sender address.' })
  if (!settings?.purposes_approved[sequence.purpose]) out.push({ bg: 'Клиниката още не е одобрила този вид съобщения.', en: 'The clinic has not approved this kind of message yet.' })
  for (const step of sends) {
    const template = templates.find((t) => t.key === step.template_key)
    if (!template || template.status !== 'active') out.push({ bg: `Шаблонът „${step.template_key}“ липсва или е изключен.`, en: `The template “${step.template_key}” is missing or disabled.` })
    else if (!template.published_version_id) out.push({ bg: `Шаблонът „${template.name}“ няма публикувана версия.`, en: `The template “${template.name}” has no published version.` })
  }
  return [...new Map(out.map((b) => [b.en, b])).values()]
}

export async function listSequences(db: Db, orgId: string) {
  const [org, settings] = [await getOrg(db, orgId), await getSettings(db, orgId)]
  const sequences = (await must<SequenceRow[]>(db.from('followup_sequences').select('*').eq('organization_id', orgId).order('key', { ascending: true }), 'sequence read')) ?? []
  const versions = (await must<SequenceVersionRow[]>(db.from('followup_sequence_versions').select('*').eq('organization_id', orgId).order('number', { ascending: false }), 'sequence version read')) ?? []
  const templates = (await must<TemplateRow[]>(db.from('followup_templates').select('*').eq('organization_id', orgId), 'template read')) ?? []
  return sequences.map((s) => {
    const mine = versions.filter((v) => v.sequence_id === s.id)
    const shown = mine.find((v) => v.id === s.live_version_id) ?? mine[0]
    const { steps, reasons } = shown ? stepsOf(shown) : { steps: [], reasons: [] }
    return {
      id: s.id,
      key: s.key,
      name: s.name,
      purpose: s.purpose,
      trigger: s.trigger,
      status: s.status,
      version: shown?.number ?? 1,
      reasons,
      exits: shown?.exits ?? [],
      steps: steps.map((step) => ({ ...step, template: step.template_key ? templates.find((t) => t.key === step.template_key) ?? null : null })),
      blockers: activationBlockers(s, steps, org, settings, templates),
      text: MASTER_SEQUENCES.find((m) => m.key === s.key)?.text ?? null,
    }
  })
}

/**
 * Switch a sequence on (publishing its draft), pause it, or take it back to
 * draft. Going live needs every blocker cleared. Pausing or un-publishing does
 * not need a reason and always works: stopping is never the hard direction.
 */
export async function setSequenceStatus(db: Db, orgId: string, id: string, to: 'live' | 'paused' | 'draft', actor: Actor, nowIso: string): Promise<void> {
  const sequence = await must<SequenceRow>(db.from('followup_sequences').select('*').eq('organization_id', orgId).eq('id', id).maybeSingle(), 'sequence read')
  if (!sequence) throw new FollowupError(SEQUENCE_NOT_FOUND)
  if (to !== 'live') {
    await must(db.from('followup_sequences').update({ status: to, updated_at: nowIso }).eq('organization_id', orgId).eq('id', id), 'sequence update')
    return
  }
  const versions = (await must<SequenceVersionRow[]>(
    db.from('followup_sequence_versions').select('*').eq('organization_id', orgId).eq('sequence_id', id).order('number', { ascending: false }),
    'sequence version read',
  )) ?? []
  const latest = versions[0]
  if (!latest) throw new FollowupError(SEQUENCE_NOT_FOUND)
  const templates = (await must<TemplateRow[]>(db.from('followup_templates').select('*').eq('organization_id', orgId), 'template read')) ?? []
  const blockers = activationBlockers(sequence, stepsOf(latest).steps, await getOrg(db, orgId), await getSettings(db, orgId), templates)
  if (blockers.length) throw new FollowupError(blockers[0])

  if (latest.status === 'draft') {
    for (const v of versions.filter((x) => x.status === 'published')) {
      await must(db.from('followup_sequence_versions').update({ status: 'retired', updated_at: nowIso }).eq('organization_id', orgId).eq('id', v.id), 'sequence version retire')
    }
    await must(
      db.from('followup_sequence_versions').update({ status: 'published', approved_by: actor.userId, published_at: nowIso, updated_at: nowIso }).eq('organization_id', orgId).eq('id', latest.id),
      'sequence publish',
    )
  }
  const liveVersion = latest.status === 'retired' ? versions.find((v) => v.status === 'published') ?? latest : latest
  await must(db.from('followup_sequences').update({ status: 'live', live_version_id: liveVersion.id, updated_at: nowIso }).eq('organization_id', orgId).eq('id', id), 'sequence update')
}
