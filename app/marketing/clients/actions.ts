'use server'

import { amount, flag, many, nullable, run, text } from '@/lib/marketing/actions'
import { OFFER_FIELDS } from '@/lib/marketing/brief'
import { MarketingError, acceptPlaybookUpdate, assignTreatment, list, log, must, saveVersion, type Db } from '@/lib/marketing/service'
import { REQUIRE_LABELS } from '@/lib/marketing/status'
import { APPLICABILITY, EVIDENCE, OPERATIONAL, type Client, type ClientTreatment, type Concept, type Offer, type Override, type PlaybookItem, type Treatment } from '@/lib/marketing/types'
import {
  BRAND_FIELDS, KNOWN_CLIENTS, LAST_STEP, PROFILE_CHANNELS, PROFILE_CLINICAL, PROFILE_COMMERCIAL, PROFILE_IDENTITY, SCORE_FIELDS, WORDING_FIELDS,
  matchOrganisation, suggestCode, type FieldDef,
} from './fields'
import { chosenOrganisation, organisations, people } from './load'

/**
 * Everything a member of staff changes about a client: the record itself, the
 * onboarding wizard, treatments, the overrides on inherited concepts, offers,
 * notes and settings.
 *
 * Two things hold throughout. A client record links to an organisation and
 * never creates one. And an override is the whole difference between a client
 * and the master library: the master row is not edited from here.
 */

const today = () => new Date().toISOString().slice(0, 10)
const now = () => new Date().toISOString()
const home = (code: string, tab?: string) => `/marketing/clients/${code}${tab ? `?tab=${tab}` : ''}`

async function clientById(db: Db, id: string): Promise<Client> {
  const row = id ? ((await must(db.from('mkt_clients').select('*').eq('id', id).maybeSingle(), 'client')) as Client | null) : null
  if (!row) throw new MarketingError('That client does not exist.')
  return row
}

/** Answers typed into a group of fields, merged over what is stored. An emptied answer is removed, not kept as "". */
function merged(base: Record<string, string>, form: FormData, fields: FieldDef[], prefix: string): Record<string, string> {
  const next = { ...(base ?? {}) }
  for (const f of fields) {
    const value = text(form, `${prefix}${f.key}`)
    if (value) next[f.key] = value
    else delete next[f.key]
  }
  return next
}

function currencyOf(form: FormData, fallback: string): string {
  const raw = text(form, 'currency').toUpperCase() || fallback
  if (!/^[A-Z]{3}$/.test(raw)) throw new MarketingError('Currency is a three-letter code, for example EUR.')
  return raw
}

function link(form: FormData, name: string, what: string): string | null {
  const raw = text(form, name)
  if (!raw) return null
  if (!/^https?:\/\/\S+$/i.test(raw)) throw new MarketingError(`${what} must be a full link starting with http:// or https://.`)
  return raw
}

async function codeOf(db: Db, form: FormData, name: string, current: Client | null): Promise<string> {
  const taken = (await list<{ id: string; code: string }>(db.from('mkt_clients').select('id, code'), 'codes')).filter((c) => c.id !== current?.id)
  const raw = text(form, 'code').toUpperCase()
  const code = raw || current?.code || suggestCode(name, taken.map((c) => c.code))
  if (!/^[A-Z0-9]{2,8}$/.test(code)) throw new MarketingError('The code is 2 to 8 letters or digits, for example SNAP.')
  if (taken.some((c) => c.code === code)) throw new MarketingError(`The code ${code} is already used by another client.`)
  if (current && code !== current.code) {
    // The code is written into every creative name; changing it afterwards would orphan those names.
    const briefs = await list<{ id: string }>(db.from('mkt_briefs').select('id').eq('client_id', current.id).limit(1), 'briefs')
    if (briefs.length) throw new MarketingError('This client already has briefs named with its code, so the code can no longer change.')
  }
  return code
}

/** Step 1: who the client is. Shared by "new client" and by the wizard when it is reopened. */
async function identity(db: Db, form: FormData, current: Client | null): Promise<Record<string, unknown>> {
  const name = text(form, 'name')
  if (!name) throw new MarketingError('Give the client a name.')
  const kind = text(form, 'kind') === 'internal' ? 'internal' : 'clinic'
  return {
    name,
    code: await codeOf(db, form, name, current),
    kind,
    organization_id: await chosenOrganisation(db, text(form, 'organization_id'), current?.id ?? null),
    currency: currencyOf(form, current?.currency ?? 'EUR'),
    profile: merged(current?.profile ?? {}, form, PROFILE_IDENTITY, 'p_'),
  }
}

/** What one group of the profile becomes. The wizard's steps 2-5 and the profile tab both save through this. */
function groupPatch(group: string, form: FormData, client: Client): Record<string, unknown> {
  switch (group) {
    case 'identity':
      return { profile: merged(client.profile, form, PROFILE_IDENTITY, 'p_'), currency: currencyOf(form, client.currency) }
    case 'brand':
      return { brand: merged(client.brand, form, BRAND_FIELDS, 'b_') }
    case 'clinical':
      return {
        profile: merged(client.profile, form, PROFILE_CLINICAL, 'p_'),
        approved_claims: text(form, 'approved_claims'),
        prohibited_claims: text(form, 'prohibited_claims'),
        verified_facts: many(form, 'fact').filter((f) => f in REQUIRE_LABELS),
      }
    case 'commercial':
      return {
        profile: merged(client.profile, form, PROFILE_COMMERCIAL, 'p_'),
        monthly_budget: amount(form, 'monthly_budget'),
        retainer: amount(form, 'retainer'),
        fee_per_booking: amount(form, 'fee_per_booking'),
        commercial_confirmed: flag(form, 'commercial_confirmed'),
      }
    case 'channels':
      return {
        profile: merged(client.profile, form, PROFILE_CHANNELS, 'p_'),
        meta_ad_account: nullable(form, 'meta_ad_account'),
        meta_page_id: nullable(form, 'meta_page_id'),
        higgsfield_project_url: link(form, 'higgsfield_project_url', 'The Higgsfield project URL'),
      }
    default:
      throw new MarketingError('Unknown section.')
  }
}

async function update(db: Db, client: Client, patch: Record<string, unknown>): Promise<void> {
  await must(db.from('mkt_clients').update({ ...patch, updated_at: now() }).eq('id', client.id).select(), 'client')
}

// ------------------------------------------------------------- new clients
/** One click for a client we already know by name. Creates a draft marketing client; never an organisation. */
export async function startKnownClient(form: FormData) {
  await run('/marketing/clients', 'write', async ({ db, session }) => {
    const known = KNOWN_CLIENTS.find((k) => k.code === text(form, 'known'))
    if (!known) throw new MarketingError('That is not one of the known clients.')
    const existing = await list<{ code: string; organization_id: string | null }>(db.from('mkt_clients').select('code, organization_id'), 'clients')
    if (existing.some((c) => c.code === known.code)) return { to: `/marketing/clients/${known.code}/onboarding`, ok: `${known.name} already exists.` }
    const { org, note } = matchOrganisation(await organisations(db), known.match, existing.map((c) => c.organization_id))
    const row = (await must(db.from('mkt_clients').insert({
      code: known.code, name: known.name, kind: known.kind, status: 'onboarding', onboarding_step: 1,
      organization_id: org?.id ?? null, owner_id: session.id,
      // Terms as they were told to us. Loaded unconfirmed: a person confirms them in step 4.
      ...(known.terms ? { ...known.terms, commercial_confirmed: false } : {}),
    }).select().single(), 'client')) as Client
    await log(db, 'client.created', { type: 'client', id: row.id, clientId: row.id }, { code: row.code, from: 'known_list', organisation_linked: Boolean(org), terms_preloaded: Boolean(known.terms) })
    return { to: `/marketing/clients/${row.code}/onboarding?step=1`, ok: `Draft created. ${org ? `Linked to the existing organisation "${org.name}".` : note}` }
  })
}

export async function createClient(form: FormData) {
  await run('/marketing/clients/new', 'write', async ({ db, session }) => {
    const patch = await identity(db, form, null)
    const row = (await must(db.from('mkt_clients').insert({ ...patch, status: 'onboarding', onboarding_step: 2, owner_id: session.id }).select().single(), 'client')) as Client
    await log(db, 'client.created', { type: 'client', id: row.id, clientId: row.id }, { code: row.code, from: 'wizard', organisation_linked: Boolean(row.organization_id) })
    return { to: `/marketing/clients/${row.code}/onboarding?step=2` }
  })
}

// --------------------------------------------------------------- onboarding
const STEP_GROUP: Record<number, string> = { 2: 'brand', 3: 'clinical', 4: 'commercial', 5: 'channels' }

/** Save one step as a draft. "Save and continue" also moves the place the wizard resumes from. */
export async function saveOnboardingStep(form: FormData) {
  const step = Number(text(form, 'step'))
  // Step 1 has a visible "code" field of its own, so the address to return to travels under another name.
  const back = `/marketing/clients/${text(form, 'at')}/onboarding?step=${step}`
  await run(back, 'write', async ({ db }) => {
    const client = await clientById(db, text(form, 'client_id'))
    if (!Number.isInteger(step) || step < 1 || step > 6) throw new MarketingError('Unknown step.')
    let patch: Record<string, unknown> = {}
    if (step === 1) patch = await identity(db, form, client)
    else if (step === 6) await saveTreatments(db, client, form)
    else patch = groupPatch(STEP_GROUP[step], form, client)

    const forward = text(form, 'intent') !== 'stay'
    const resume = forward ? Math.max(client.onboarding_step, Math.min(step + 1, LAST_STEP)) : client.onboarding_step
    await update(db, client, { ...patch, onboarding_step: resume })
    await log(db, 'client.onboarding_saved', { type: 'client', id: client.id, clientId: client.id }, {
      step, ...(step === 4 && patch.commercial_confirmed !== client.commercial_confirmed ? { commercial_confirmed: patch.commercial_confirmed } : {}),
    })
    const code = (patch.code as string | undefined) ?? client.code
    return { to: `/marketing/clients/${code}/onboarding?step=${forward ? step + 1 : step}`, ok: forward ? undefined : 'Draft saved.' }
  })
}

/** Step 6. Assigning pins the playbook version and creates the onboarding tasks; a treatment already assigned is left as it is. */
async function saveTreatments(db: Db, client: Client, form: FormData): Promise<void> {
  const treatments = await list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false), 'treatments')
  for (const id of many(form, 'treatment')) {
    if (!treatments.some((t) => t.id === id)) throw new MarketingError('One of the chosen treatments does not exist.')
    const ct = await assignTreatment(db, client.id, id, today())
    const priority = Number(text(form, `priority_${id}`) || ct.priority)
    if (!Number.isInteger(priority) || priority < 1 || priority > 999) throw new MarketingError('Priority is a whole number from 1 to 999; 1 comes first.')
    if (priority !== ct.priority) await must(db.from('mkt_client_treatments').update({ priority }).eq('id', ct.id).select(), 'priority')
  }
}

/** The end of onboarding. It changes the client's status and nothing else: no campaign, ad or message is started by it. */
export async function activateClient(form: FormData) {
  const back = `/marketing/clients/${text(form, 'code')}/onboarding?step=${LAST_STEP}`
  await run(back, 'write', async ({ db }) => {
    const client = await clientById(db, text(form, 'client_id'))
    if (client.status === 'active') return { to: home(client.code) }
    if (client.status === 'archived') throw new MarketingError('This client is archived. Change its status in Settings first.')
    const cts = await list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', client.id).neq('status', 'archived'), 'treatments')
    if (!cts.length) throw new MarketingError('Choose at least one treatment in step 6 before activating.')
    await update(db, client, { status: 'active', onboarding_step: LAST_STEP })
    await log(db, 'client.activated', { type: 'client', id: client.id, clientId: client.id }, { treatments: cts.length, commercial_confirmed: client.commercial_confirmed })
    return { to: home(client.code), ok: 'Client activated. Nothing was launched: campaigns and ads start only when someone starts them.' }
  })
}

// ------------------------------------------------------------------ profile
export async function saveProfileGroup(form: FormData) {
  await run(home(text(form, 'code'), 'profile'), 'write', async ({ db }) => {
    const client = await clientById(db, text(form, 'client_id'))
    const group = text(form, 'group')
    const patch = groupPatch(group, form, client)
    await update(db, client, patch)
    await log(db, 'client.profile_saved', { type: 'client', id: client.id, clientId: client.id }, {
      group, ...(group === 'commercial' && patch.commercial_confirmed !== client.commercial_confirmed ? { commercial_confirmed: patch.commercial_confirmed } : {}),
    })
    return { ok: 'Saved.' }
  })
}

// --------------------------------------------------------------- treatments
export async function addTreatment(form: FormData) {
  await run(home(text(form, 'code'), 'treatments'), 'write', async ({ db }) => {
    const client = await clientById(db, text(form, 'client_id'))
    const treatment = (await must(db.from('mkt_treatments').select('*').eq('id', text(form, 'treatment_id')).maybeSingle(), 'treatment')) as Treatment | null
    if (!treatment || treatment.archived) throw new MarketingError('Choose a treatment.')
    await assignTreatment(db, client.id, treatment.id, today())
    return { ok: `${treatment.name} added. Its playbook version is pinned and the onboarding tasks are in Tasks.` }
  })
}

export async function saveClientTreatment(form: FormData) {
  await run(home(text(form, 'code'), 'treatments'), 'write', async ({ db }) => {
    const ct = (await must(db.from('mkt_client_treatments').select('*').eq('id', text(form, 'ct')).maybeSingle(), 'client treatment')) as ClientTreatment | null
    if (!ct) throw new MarketingError('That treatment is not assigned to this client.')
    const priority = Number(text(form, 'priority'))
    if (!Number.isInteger(priority) || priority < 1 || priority > 999) throw new MarketingError('Priority is a whole number from 1 to 999; 1 comes first.')
    const status = text(form, 'status')
    if (!['planning', 'active', 'paused', 'archived'].includes(status)) throw new MarketingError('Choose a status.')
    await must(db.from('mkt_client_treatments').update({
      priority, status, monthly_budget: amount(form, 'monthly_budget'), objectives: text(form, 'objectives'), landing_url: link(form, 'landing_url', 'The landing URL'),
    }).eq('id', ct.id).select(), 'client treatment')
    await log(db, 'client.treatment_saved', { type: 'client_treatment', id: ct.id, clientId: ct.client_id }, { status, priority })
    return { ok: 'Saved.' }
  })
}

export async function acceptUpdate(form: FormData) {
  await run(home(text(form, 'code'), 'treatments'), 'write', async ({ db }) => {
    const keep = form.getAll('keep').map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id))
    const version = await acceptPlaybookUpdate(db, text(form, 'ct'), { keepConceptIds: keep })
    return { ok: `Now on playbook version ${version}.${keep.length ? ` The previous wording of ${keep.length} concept${keep.length === 1 ? '' : 's'} was kept as this client's own.` : ''} Existing briefs and experiments keep the version they were made on.` }
  })
}

// ---------------------------------------------------------------- overrides
interface OverrideContext { ct: ClientTreatment; client: Client; concept: Concept; existing: Override | null }

async function overrideContext(db: Db, form: FormData): Promise<OverrideContext> {
  const ct = (await must(db.from('mkt_client_treatments').select('*').eq('id', text(form, 'ct')).maybeSingle(), 'client treatment')) as ClientTreatment | null
  const concept = (await must(db.from('mkt_concepts').select('*').eq('id', text(form, 'concept')).maybeSingle(), 'concept')) as Concept | null
  if (!ct || !concept) throw new MarketingError('That concept or treatment does not exist.')
  if (concept.playbook_id !== ct.playbook_id || (concept.client_id && concept.client_id !== ct.client_id)) throw new MarketingError('That concept is not part of this client\'s playbook.')
  const client = await clientById(db, ct.client_id)
  const existing = (await must(
    db.from('mkt_client_overrides').select('*').eq('client_treatment_id', ct.id).eq('entity_type', 'concept').eq('entity_id', concept.id).maybeSingle(), 'override',
  )) as Override | null
  return { ct, client, concept, existing }
}

/** One row per concept per client treatment. Only the columns given change; the rest of the row stays. */
async function writeOverride(db: Db, userId: string, c: OverrideContext, patch: Partial<Override>): Promise<void> {
  await must(db.from('mkt_client_overrides').upsert(
    { client_treatment_id: c.ct.id, entity_type: 'concept', entity_id: c.concept.id, ...patch, updated_by: userId, updated_at: now() },
    { onConflict: 'client_treatment_id,entity_type,entity_id' },
  ).select(), 'override')
}

const matrixBack = (form: FormData) => text(form, 'back') || home(text(form, 'code'), 'matrix')
const overrideRef = (c: OverrideContext) => ({ type: 'concept', id: c.concept.id, clientId: c.client.id })

export async function setApplicability(form: FormData) {
  await run(matrixBack(form), 'write', async ({ db, session }) => {
    const c = await overrideContext(db, form)
    if (flag(form, 'clear')) {
      await writeOverride(db, session.id, c, { applicability: null, applicability_reason: null })
      await log(db, 'override.applicability_cleared', overrideRef(c), { concept: c.concept.code })
      return { ok: 'Back to the rule: applicability follows the verified facts again.' }
    }
    const value = text(form, 'applicability') as Override['applicability']
    if (!value || !APPLICABILITY.includes(value)) throw new MarketingError('Choose applicable, requires review or not applicable.')
    const reason = text(form, 'reason')
    if (!reason) throw new MarketingError('Say why. The reason is shown wherever this decision is.')
    await writeOverride(db, session.id, c, { applicability: value, applicability_reason: reason })
    await log(db, 'override.applicability_set', overrideRef(c), { concept: c.concept.code, applicability: value })
    return { ok: 'Applicability set.' }
  })
}

export async function setPlanned(form: FormData) {
  await run(matrixBack(form), 'write', async ({ db, session }) => {
    const c = await overrideContext(db, form)
    const fields = { ...(c.existing?.fields ?? {}) }
    const planned = flag(form, 'planned')
    if (planned) fields.planned = 'yes'
    else delete fields.planned
    await writeOverride(db, session.id, c, { fields })
    await log(db, planned ? 'override.planned' : 'override.unplanned', overrideRef(c), { concept: c.concept.code })
    return { ok: planned ? 'Marked as planned.' : 'No longer planned.' }
  })
}

export async function saveWording(form: FormData) {
  await run(matrixBack(form), 'write', async ({ db, session }) => {
    const c = await overrideContext(db, form)
    const fields = { ...(c.existing?.fields ?? {}) }
    const changed: string[] = []
    for (const [key] of WORDING_FIELDS) {
      const value = text(form, `w_${key}`)
      if ((fields[key] ?? '') !== value) changed.push(key)
      if (value) fields[key] = value
      else delete fields[key]
    }
    if (!changed.length) return
    await writeOverride(db, session.id, c, { fields })
    await log(db, 'override.wording_saved', overrideRef(c), { concept: c.concept.code, fields: changed })
    return { ok: 'Client wording saved. The master concept is unchanged.' }
  })
}

export async function setManualStatus(form: FormData) {
  await run(matrixBack(form), 'write', async ({ db, session }) => {
    const c = await overrideContext(db, form)
    if (flag(form, 'clear')) {
      await writeOverride(db, session.id, c, { manual_operational: null, manual_evidence: null, manual_reason: null })
      await log(db, 'override.manual_status_cleared', overrideRef(c), { concept: c.concept.code })
      return { ok: 'Manual status cleared. Both statuses follow the linked records again.' }
    }
    const operational = (text(form, 'manual_operational') || null) as Override['manual_operational']
    const evidence = (text(form, 'manual_evidence') || null) as Override['manual_evidence']
    if (operational && !OPERATIONAL.includes(operational)) throw new MarketingError('Unknown operational status.')
    if (evidence && !EVIDENCE.includes(evidence)) throw new MarketingError('Unknown evidence status.')
    if (!operational && !evidence) throw new MarketingError('Choose a status to set by hand, or clear the manual status.')
    const reason = text(form, 'reason')
    if (!reason) throw new MarketingError('A status set by hand needs a reason. It is shown next to the status.')
    await writeOverride(db, session.id, c, { manual_operational: operational, manual_evidence: evidence, manual_reason: reason })
    await log(db, 'override.manual_status_set', overrideRef(c), { concept: c.concept.code, operational, evidence })
    return { ok: 'Status set by hand. It is marked with * wherever it appears.' }
  })
}

// ------------------------------------------------------------------- offers
const offerBack = (code: string, id?: string) => `/marketing/clients/${code}?tab=offers${id ? `&offer=${id}` : ''}`

async function offerById(db: Db, id: string): Promise<{ offer: Offer; client: Client }> {
  const offer = id ? ((await must(db.from('mkt_offers').select('*').eq('id', id).maybeSingle(), 'offer')) as Offer | null) : null
  if (!offer) throw new MarketingError('That offer does not exist.')
  return { offer, client: await clientById(db, offer.client_id) }
}

export async function createOffer(form: FormData) {
  await run(offerBack(text(form, 'code')), 'write', async ({ db }) => {
    const client = await clientById(db, text(form, 'client_id'))
    const cts = await list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', client.id), 'treatments')
    let treatmentId = nullable(form, 'treatment_id')
    if (treatmentId && !cts.some((ct) => ct.treatment_id === treatmentId)) throw new MarketingError('That treatment is not assigned to this client.')

    const templateId = text(form, 'template_id')
    let template: PlaybookItem | null = null
    if (templateId) {
      template = (await must(db.from('mkt_playbook_items').select('*').eq('id', templateId).eq('kind', 'offer_template').maybeSingle(), 'template')) as PlaybookItem | null
      const ct = cts.find((x) => x.playbook_id === template?.playbook_id)
      if (!template || !ct) throw new MarketingError('That template is not in one of this client\'s playbooks.')
      treatmentId = treatmentId ?? ct.treatment_id
    }
    const title = text(form, 'title') || template?.title || ''
    if (!title) throw new MarketingError('Give the offer a title.')
    // A template supplies only the answers it actually holds; the rest start empty for a person to write.
    const body: Record<string, string> = {}
    for (const key of Object.keys(OFFER_FIELDS)) {
      const value = template?.data?.[key]
      if (typeof value === 'string' && value.trim()) body[key] = value.trim()
    }
    const row = (await must(db.from('mkt_offers').insert({
      client_id: client.id, treatment_id: treatmentId, template_code: template?.code ?? null, title, body,
    }).select().single(), 'offer')) as Offer
    await saveVersion(db, 'offer', row.id, 1, { title: row.title, body: row.body, score: row.score }, template ? `From template ${template.code}` : 'Created')
    await log(db, 'offer.created', { type: 'offer', id: row.id, clientId: client.id }, { template: template?.code ?? null })
    return { to: offerBack(client.code, row.id), ok: template ? `Offer created from ${template.code} as a draft, version 1.` : 'Offer created as a draft, version 1.' }
  })
}

/** Every save is a new version, and an offer that was approved or in review is a draft again: what was approved is not what is there now. */
export async function saveOffer(form: FormData) {
  await run(offerBack(text(form, 'code'), text(form, 'offer')), 'write', async ({ db }) => {
    const { offer, client } = await offerById(db, text(form, 'offer'))
    if (offer.status === 'retired') throw new MarketingError('A retired offer is kept as it was. Create a new offer instead.')
    const title = text(form, 'title')
    if (!title) throw new MarketingError('Give the offer a title.')
    const body: Record<string, string> = {}
    for (const key of Object.keys(OFFER_FIELDS)) {
      const value = text(form, `f_${key}`)
      if (value) body[key] = value
    }
    const score: Record<string, number> = {}
    for (const [key] of SCORE_FIELDS) {
      const raw = text(form, `s_${key}`)
      if (!raw) continue
      const n = Number(raw)
      if (!Number.isInteger(n) || n < 1 || n > 5) throw new MarketingError('Each score is a whole number from 1 to 5.')
      score[key] = n
    }
    const same = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())
    if (title === offer.title && same(body, offer.body ?? {}) && same(score, offer.score ?? {})) return { ok: 'Nothing changed.' }

    const version = offer.version + 1
    const reopened = offer.status === 'approved' || offer.status === 'in_review'
    await must(db.from('mkt_offers').update({
      title, body, score, version, status: reopened ? 'draft' : offer.status, approved_by: null, updated_at: now(),
    }).eq('id', offer.id).select(), 'offer')
    await saveVersion(db, 'offer', offer.id, version, { title, body, score })
    await log(db, 'offer.saved', { type: 'offer', id: offer.id, clientId: client.id }, { version, returned_to_draft: reopened })
    return { ok: reopened ? `Saved as version ${version}. The offer is a draft again and needs a new review.` : `Saved as version ${version}.` }
  })
}

async function moveOffer(form: FormData, permission: 'write' | 'approve', from: Offer['status'][], to: Offer['status'], action: string, done: string) {
  await run(offerBack(text(form, 'code'), text(form, 'offer')), permission, async ({ db, session }) => {
    const { offer, client } = await offerById(db, text(form, 'offer'))
    if (!from.includes(offer.status)) throw new MarketingError(`An offer that is ${offer.status.replace('_', ' ')} cannot be moved to ${to.replace('_', ' ')}.`)
    await must(db.from('mkt_offers').update({ status: to, approved_by: to === 'approved' ? session.id : null, updated_at: now() }).eq('id', offer.id).select(), 'offer')
    await log(db, action, { type: 'offer', id: offer.id, clientId: client.id }, { version: offer.version })
    return { ok: done }
  })
}

export async function sendOfferForReview(form: FormData) {
  await moveOffer(form, 'write', ['draft'], 'in_review', 'offer.sent_for_review', 'Sent for review.')
}

export async function approveOffer(form: FormData) {
  await moveOffer(form, 'approve', ['in_review'], 'approved', 'offer.approved', 'Offer approved. Briefs may now use it.')
}

export async function retireOffer(form: FormData) {
  await moveOffer(form, 'write', ['draft', 'in_review', 'approved'], 'retired', 'offer.retired', 'Offer retired. Its history is kept.')
}

// -------------------------------------------------------------------- notes
export async function addComment(form: FormData) {
  await run(home(text(form, 'code'), 'notes'), 'write', async ({ db }) => {
    const client = await clientById(db, text(form, 'client_id'))
    const body = text(form, 'body')
    if (!body) throw new MarketingError('Write the note first.')
    const row = (await must(db.from('mkt_comments').insert({ entity_type: 'client', entity_id: client.id, body }).select('id').single(), 'comment')) as { id: string }
    await log(db, 'client.comment_added', { type: 'client', id: client.id, clientId: client.id }, { comment: row.id })
  })
}

// ----------------------------------------------------------------- settings
export async function saveSettings(form: FormData) {
  await run(home(text(form, 'code'), 'settings'), 'write', async ({ db, session }) => {
    const client = await clientById(db, text(form, 'client_id'))
    const name = text(form, 'name')
    if (!name) throw new MarketingError('Give the client a name.')
    const status = text(form, 'status') as Client['status']
    // Onboarding ends on the review step, where what will be inherited is read first; it is not skipped from here.
    const allowed: Client['status'][] = client.status === 'onboarding' ? ['onboarding', 'archived'] : ['active', 'paused', 'archived']
    if (!allowed.includes(status)) throw new MarketingError(client.status === 'onboarding' ? 'Finish onboarding to activate this client.' : 'Choose active, paused or archived.')
    const ownerId = nullable(form, 'owner_id')
    if (ownerId && ownerId !== client.owner_id && !(await people(db, session.id, session.email)).some((p) => p.id === ownerId)) throw new MarketingError('Choose an owner from the list.')
    const organizationId = await chosenOrganisation(db, text(form, 'organization_id'), client.id)

    await update(db, client, { name, status, owner_id: ownerId, organization_id: organizationId })
    const changed = [
      name !== client.name && 'name', status !== client.status && 'status', ownerId !== client.owner_id && 'owner', organizationId !== client.organization_id && 'organisation',
    ].filter(Boolean)
    if (!changed.length) return { ok: 'Nothing changed.' }
    await log(db, 'client.settings_saved', { type: 'client', id: client.id, clientId: client.id }, {
      changed, ...(status !== client.status ? { status } : {}), ...(organizationId !== client.organization_id ? { organisation_linked: Boolean(organizationId) } : {}),
    })
    return { ok: 'Saved.' }
  })
}
