import assert from 'node:assert/strict'
import test from 'node:test'
import { guessMapping, planPerformanceImport } from '../lib/marketing/csv.ts'
import { loadMatrix } from '../lib/marketing/matrix.ts'
import { parseCreativeName } from '../lib/marketing/naming.ts'
import { computeOpportunities, convertOpportunity, refreshOpportunities } from '../lib/marketing/opportunities.ts'
import {
  MarketingError,
  acceptPlaybookUpdate,
  assignTreatment,
  createBrief,
  diffPlaybooks,
  editBrief,
  evaluateExperiment,
  importPerformance,
  loadPlaybookVersion,
  markDelivery,
  promoteLearning,
  publishPlaybook,
  recordAsset,
  rollbackImport,
  seedLibrary,
  type NewBrief,
} from '../lib/marketing/service.ts'
import { clinic, database, lead, rows, user } from './followup-harness.mts'
import { as, library, mktClient, seedContent, staff, type Database, type Library, type MktClient } from './marketing-harness.mts'

/**
 * The Marketing OS's services on the real migrations, acting as signed-in
 * members of staff under row level security. Each test seeds its own treatment
 * so that what one test publishes or edits is invisible to the next.
 */

const TODAY = '2026-11-25'
const NOW = '2026-11-25T09:00:00.000Z'

const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]
const count = async (db: Database, sql: string, args: unknown[] = []): Promise<number> => Number((await one<{ n: number }>(db, `select count(*)::int as n from ${sql}`, args)).n)

const briefFor = (lib: Library, client: MktClient, ctId: string, o: Partial<NewBrief> = {}): NewBrief => ({
  clientId: client.id, clientTreatmentId: ctId, conceptId: lib.concept[`${lib.code}-A01-C01`], angleId: lib.angle[`${lib.code}-A01`],
  hookId: lib.hook[`${lib.code}-A01-C01/H01`], offerId: null, awareness: 2, format: 'static_4x5', cta: '', visualDirection: 'Plenty of space', objective: 'Qualified consultations',
  ...o,
})

/** A director, a client and the client's treatment: what almost every test starts from. */
async function world(db: Database, code: string, o: Parameters<typeof mktClient>[1] = {}) {
  const lib = await library(db, code)
  const director = await staff(db, 'director')
  const client = await mktClient(db, o)
  const ct = await assignTreatment(as(db, director), client.id, lib.treatmentId, TODAY)
  return { lib, director, client, ct, me: as(db, director) }
}

// ------------------------------------------------------------- the library
test('seeding loads the whole library, adds nothing the second time, and never overwrites an edited row', async () => {
  const db = await database()
  const admin = as(db, await user(db, true))
  const content = seedContent('SEED')

  assert.deepEqual(await seedLibrary(admin, content), { treatments: 1, playbooks: 1, items: 3, angles: 3, concepts: 4, hooks: 4, knowledge: 2, prompts: 1, research: 0 })
  assert.deepEqual(await seedLibrary(admin, content), { treatments: 0, playbooks: 0, items: 0, angles: 0, concepts: 0, hooks: 0, knowledge: 0, prompts: 0, research: 0 })

  const playbook = await one<{ id: string; status: string; published_version: number; maturity: string }>(db, `select p.* from public.mkt_playbooks p join public.mkt_treatments t on t.id = p.treatment_id where t.code = 'SEED'`)
  // Loaded, not published: publishing is a person's decision.
  assert.deepEqual([playbook.status, playbook.published_version, playbook.maturity], ['draft', 0, 'starter'])
  assert.equal(await count(db, `public.mkt_angles where playbook_id = $1`, [playbook.id]), 3)
  assert.equal(await count(db, `public.mkt_concepts where playbook_id = $1`, [playbook.id]), 4)
  assert.equal(await count(db, `public.mkt_playbook_items where playbook_id = $1`, [playbook.id]), 3)

  // Short codes, the angle's requirement carried onto its concept, and a concept that serves a second angle.
  const financed = await one<{ short_code: string; requires: string[]; origin: string; review_state: string; awareness: number[] }>(db, `select * from public.mkt_concepts where code = 'SEED-A02-C01'`)
  assert.deepEqual([financed.short_code, financed.requires, financed.origin, financed.review_state, financed.awareness], ['C01', ['financing'], 'starter', 'needs_review', [4, 5]])
  const links = await rows<{ code: string; is_primary: boolean }>(db, `select a.code, l.is_primary from public.mkt_concept_angles l join public.mkt_angles a on a.id = l.angle_id join public.mkt_concepts c on c.id = l.concept_id where c.code = 'SEED-A01-C02' order by a.code`)
  assert.deepEqual(links, [{ code: 'SEED-A01', is_primary: true }, { code: 'SEED-A03', is_primary: false }])
  assert.deepEqual((await rows<{ short_code: string }>(db, `select h.short_code from public.mkt_hooks h join public.mkt_concepts c on c.id = h.concept_id where c.code = 'SEED-A01-C01' order by 1`)).map((h) => h.short_code), ['H01', 'H02'])
  // Only what the agency stated as its own method is loaded approved; nothing else is, and no prompt is.
  assert.deepEqual(await rows(db, `select code, status from public.mkt_knowledge where code like 'K-SEED-%' order by code`), [{ code: 'K-SEED-1', status: 'approved' }, { code: 'K-SEED-2', status: 'draft' }])
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_prompts where code = 'prompt_seed'`)).status, 'draft')
  assert.deepEqual(await rows(db, `select code, review_state from public.mkt_angles where playbook_id = $1 order by code`, [playbook.id]),
    [{ code: 'SEED-A01', review_state: 'reviewed' }, { code: 'SEED-A02', review_state: 'needs_review' }, { code: 'SEED-A03', review_state: 'needs_review' }])

  // Someone edits rows of every kind. Seeding again leaves each exactly as they left it.
  await db.exec(`
    update public.mkt_angles set title = 'EDITED ANGLE', priority = 999 where code = 'SEED-A01';
    update public.mkt_concepts set idea = 'EDITED IDEA', archived = true where code = 'SEED-A01-C01';
    update public.mkt_hooks set text = 'EDITED HOOK' where concept_id = (select id from public.mkt_concepts where code = 'SEED-A01-C01') and short_code = 'H01';
    update public.mkt_knowledge set body = 'EDITED BODY', status = 'archived' where code = 'K-SEED-1';
    update public.mkt_playbooks set title = 'EDITED PLAYBOOK', sections = '{"overview":"EDITED"}' where id = '${playbook.id}';
    update public.mkt_playbook_items set title = 'EDITED ITEM' where playbook_id = '${playbook.id}' and code = 'P1';
    update public.mkt_prompts set body = 'EDITED PROMPT' where code = 'prompt_seed';
    update public.mkt_treatments set name = 'EDITED TREATMENT' where code = 'SEED';
  `)
  const before = await rows(db, `select 'a' k, title v from public.mkt_angles where code = 'SEED-A01' union all select 'c', idea from public.mkt_concepts where code = 'SEED-A01-C01'
    union all select 'h', text from public.mkt_hooks where text = 'EDITED HOOK' union all select 'k', body from public.mkt_knowledge where code = 'K-SEED-1'
    union all select 'p', title from public.mkt_playbooks where id = $1 union all select 'i', title from public.mkt_playbook_items where playbook_id = $1 and code = 'P1'
    union all select 'pr', body from public.mkt_prompts where code = 'prompt_seed' union all select 't', name from public.mkt_treatments where code = 'SEED' order by 1`, [playbook.id])
  assert.equal(before.length, 8)

  // The library grows by one angle with one concept: exactly that is added.
  const grown = seedContent('SEED')
  grown.playbooks[0].angles.push({ code: 'SEED-A04', title: 'New angle', motivation: 'm', description: 'd', awareness: [1], concepts: [{ code: 'SEED-A04-C01', title: 'New concept', idea: 'i', visual: 'v', formats: ['carousel'], hooks: [{ text: 'Нов хук' }] }] })
  assert.deepEqual(await seedLibrary(admin, grown), { treatments: 0, playbooks: 0, items: 0, angles: 1, concepts: 1, hooks: 1, knowledge: 0, prompts: 0, research: 0 })
  assert.deepEqual(await rows(db, `select 'a' k, title v from public.mkt_angles where code = 'SEED-A01' union all select 'c', idea from public.mkt_concepts where code = 'SEED-A01-C01'
    union all select 'h', text from public.mkt_hooks where text = 'EDITED HOOK' union all select 'k', body from public.mkt_knowledge where code = 'K-SEED-1'
    union all select 'p', title from public.mkt_playbooks where id = $1 union all select 'i', title from public.mkt_playbook_items where playbook_id = $1 and code = 'P1'
    union all select 'pr', body from public.mkt_prompts where code = 'prompt_seed' union all select 't', name from public.mkt_treatments where code = 'SEED' order by 1`, [playbook.id]), before)
  assert.equal((await one<{ archived: boolean }>(db, `select archived from public.mkt_concepts where code = 'SEED-A01-C01'`)).archived, true)
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_knowledge where code = 'K-SEED-1'`)).status, 'archived')
  assert.equal(await count(db, `public.mkt_hooks h join public.mkt_concepts c on c.id = h.concept_id where c.playbook_id = $1`, [playbook.id]), 5)
})

// --------------------------------------------------------------- playbooks
test('a client pins the published playbook version, and publishing a new one changes nothing for them until they accept it', async () => {
  const db = await database()
  const lib = await library(db, 'PUB')
  const director = await staff(db, 'director')
  const me = as(db, director)
  const client = await mktClient(db)

  // Unpublished: assigning publishes it first, because a client must stand on a version that exists.
  assert.equal((await one<{ published_version: number }>(db, `select published_version from public.mkt_playbooks where id = $1`, [lib.playbookId])).published_version, 0)
  const ct = await assignTreatment(me, client.id, lib.treatmentId, TODAY)
  assert.deepEqual([ct.playbook_id, ct.playbook_version], [lib.playbookId, 1])
  assert.deepEqual(await one(db, `select published_version, status from public.mkt_playbooks where id = $1`, [lib.playbookId]), { published_version: 1, status: 'published' })
  assert.equal(await count(db, `public.mkt_versions where entity_type = 'playbook' and entity_id = $1`, [lib.playbookId]), 1)

  // Onboarding tasks, once, dated from the day given.
  const tasks = await rows<{ title: string; due_date: string; category: string; dedupe_key: string }>(db, `select title, due_date::text, category, dedupe_key from public.mkt_tasks where entity_id = $1 order by due_date, title`, [ct.id])
  assert.equal(tasks.length, 7)
  assert.equal(new Set(tasks.map((t) => t.dedupe_key)).size, 7)
  assert.equal(tasks[0].due_date, '2026-11-28')
  assert.equal(tasks.at(-1)!.due_date, '2026-12-09')
  // Assigning again returns the same row and makes no second set of tasks or second version.
  const again = await assignTreatment(me, client.id, lib.treatmentId, '2027-01-01')
  assert.equal(again.id, ct.id)
  assert.equal(await count(db, `public.mkt_tasks where client_id = $1`, [client.id]), 7)
  assert.equal(await count(db, `public.mkt_client_treatments where client_id = $1`, [client.id]), 1)
  assert.equal(await count(db, `public.mkt_versions where entity_type = 'playbook' and entity_id = $1`, [lib.playbookId]), 1)
  // A second client joins the already-published version without publishing another, and can opt out of the tasks.
  const second = await mktClient(db)
  const ct2 = await assignTreatment(me, second.id, lib.treatmentId, TODAY, { tasks: false })
  assert.equal(ct2.playbook_version, 1)
  assert.equal(await count(db, `public.mkt_tasks where client_id = $1`, [second.id]), 0)
  assert.equal((await one<{ published_version: number }>(db, `select published_version from public.mkt_playbooks where id = $1`, [lib.playbookId])).published_version, 1)

  const before = await createBrief(me, briefFor(lib, client, ct.id))
  assert.equal(before.playbook_version, 1)

  // The master library changes: an angle is retitled, a concept and its hook are added, a hook is removed,
  // a section is rewritten - and one client's own concept is made, which is not master.
  const added = await one<{ id: string }>(db, `insert into public.mkt_concepts (playbook_id, code, short_code, title, idea) values ($1, 'PUB-A03-C02', 'C02', 'Added concept', 'New') returning id`, [lib.playbookId])
  await db.query(`insert into public.mkt_concept_angles (concept_id, angle_id, is_primary) values ($1, $2, true)`, [added.id, lib.angle['PUB-A03']])
  await db.query(`insert into public.mkt_hooks (concept_id, short_code, text) values ($1, 'H01', 'Добавен хук')`, [added.id])
  const own = await one<{ id: string }>(db, `insert into public.mkt_concepts (playbook_id, client_id, code, short_code, title) values ($1, $2, 'PUB-A01-C90', 'C90', 'Client-made') returning id`, [lib.playbookId, client.id])
  await db.query(`insert into public.mkt_concept_angles (concept_id, angle_id, is_primary) values ($1, $2, true)`, [own.id, lib.angle['PUB-A01']])
  await db.query(`insert into public.mkt_hooks (concept_id, short_code, text) values ($1, 'H01', 'Хук на клиента')`, [own.id])
  await db.query(`update public.mkt_angles set title = 'Confidence, retitled' where id = $1`, [lib.angle['PUB-A01']])
  await db.query(`delete from public.mkt_hooks where id = $1`, [lib.hook['PUB-A01-C02/H01']])
  await db.query(`update public.mkt_playbooks set sections = sections || '{"overview":"Rewritten."}'::jsonb where id = $1`, [lib.playbookId])

  assert.equal(await publishPlaybook(me, lib.playbookId, 'Second version'), 2)
  // Neither client moved.
  assert.deepEqual(await rows(db, `select playbook_version from public.mkt_client_treatments where playbook_id = $1`, [lib.playbookId]), [{ playbook_version: 1 }, { playbook_version: 1 }])

  const v1 = await loadPlaybookVersion(me, lib.playbookId, 1)
  const v2 = await loadPlaybookVersion(me, lib.playbookId, 2)
  assert.ok(v1 && v2)
  assert.equal(await loadPlaybookVersion(me, lib.playbookId, 0), null)
  assert.equal(await loadPlaybookVersion(me, lib.playbookId, 3), null)
  // Version 1 is still what it was when it was published.
  assert.equal(v1.angles.find((a) => a.code === 'PUB-A01')!.title, 'Confidence at work')
  assert.equal(v1.concepts.length, 4)
  assert.equal(v1.hooks.length, 4)
  // A client's own concept and its hook are not part of the master snapshot.
  assert.ok(!v2.concepts.some((c) => c.code === 'PUB-A01-C90'))
  assert.ok(!v2.hooks.some((h) => h.concept_id === own.id))
  assert.ok(!v2.conceptAngles.some((l) => l.concept_id === own.id))

  const diff = diffPlaybooks(v1, v2)
  assert.deepEqual(diff.added.map((x) => `${x.type}:${x.code}`).sort(), ['concept:PUB-A03-C02', 'hook:PUB-A03-C02-H01'])
  assert.deepEqual(diff.removed, [{ type: 'hook', code: 'PUB-A01-C02-H01', title: 'Презентация без притеснение.' }])
  assert.deepEqual(diff.changed.map((x) => [x.type, x.code, x.fields]).sort(), [['angle', 'PUB-A01', ['title']], ['playbook', 'sections', ['overview']]])
  // Against nothing, everything is new and nothing is "changed".
  const first = diffPlaybooks(null, v1)
  assert.deepEqual([first.added.length, first.removed.length, first.changed.length], [3 + 4 + 4 + 3, 0, 0])
  assert.deepEqual(diffPlaybooks(v2, v2), { added: [], removed: [], changed: [] })

  // The client accepts: the pin moves. The brief written against version 1 still says version 1.
  assert.equal(await acceptPlaybookUpdate(me, ct.id), 2)
  assert.equal((await one<{ playbook_version: number }>(db, `select playbook_version from public.mkt_client_treatments where id = $1`, [ct.id])).playbook_version, 2)
  assert.equal((await one<{ playbook_version: number }>(db, `select playbook_version from public.mkt_client_treatments where id = $1`, [ct2.id])).playbook_version, 1)
  assert.equal((await one<{ playbook_version: number }>(db, `select playbook_version from public.mkt_briefs where id = $1`, [before.id])).playbook_version, 1)
  assert.equal((await createBrief(me, briefFor(lib, client, ct.id, { format: 'static_1x1' }))).playbook_version, 2)
  assert.equal((await createBrief(me, briefFor(lib, second, ct2.id))).playbook_version, 1)
  // Accepting when already current is a no-op and is not logged as a second acceptance.
  assert.equal(await acceptPlaybookUpdate(me, ct.id), 2)
  assert.equal(await count(db, `public.mkt_activity where action = 'client.playbook_update_accepted' and entity_id = $1`, [ct.id]), 1)
})

test('a client override changes that client\'s brief and nobody else\'s, and never the master row', async () => {
  const db = await database()
  const { lib, me, client, ct, director } = await world(db, 'OVR')
  const other = await mktClient(db)
  const otherCt = await assignTreatment(me, other.id, lib.treatmentId, TODAY)
  const conceptId = lib.concept['OVR-A01-C01']

  const { error } = await me.from('mkt_client_overrides').insert({
    client_treatment_id: ct.id, entity_type: 'concept', entity_id: conceptId,
    fields: { idea: 'THIS CLINIC: surgeons who smile in theatre.', headline: 'САМО ЗА ТАЗИ КЛИНИКА', primary_text: 'Текст на клиниката.' },
  })
  assert.equal(error, null)

  const mine = await createBrief(me, briefFor(lib, client, ct.id))
  assert.match(mine.content.concept, /THIS CLINIC: surgeons who smile in theatre\./)
  assert.doesNotMatch(mine.content.concept, /stops hiding a smile/)
  assert.match(mine.content.copy, /Headline: САМО ЗА ТАЗИ КЛИНИКА/)
  assert.match(mine.content.copy, /Текст на клиниката\./)
  assert.equal(mine.content.core_message, 'САМО ЗА ТАЗИ КЛИНИКА')
  // The production prompt is built from the same effective text.
  assert.match(mine.prompt, /THIS CLINIC: surgeons who smile in theatre\./)
  // A field the client did not change is the master's.
  assert.match(mine.content.visual, /Office, natural light, candid\./)

  const theirs = await createBrief(me, briefFor(lib, other, otherCt.id))
  assert.match(theirs.content.concept, /A professional who stops hiding a smile in meetings\./)
  assert.match(theirs.content.copy, /Headline: Увереност на работа/)
  assert.doesNotMatch(JSON.stringify(theirs.content) + theirs.prompt, /THIS CLINIC|САМО ЗА ТАЗИ КЛИНИКА/)

  assert.deepEqual(await one(db, `select idea, headline, primary_text from public.mkt_concepts where id = $1`, [conceptId]),
    { idea: 'A professional who stops hiding a smile in meetings.', headline: 'Увереност на работа', primary_text: 'Усмихвайте се спокойно на всяка среща.' })
  // One override per client, treatment and thing: a second row for the same concept is refused, not stacked.
  const second = await me.from('mkt_client_overrides').insert({ client_treatment_id: ct.id, entity_type: 'concept', entity_id: conceptId, fields: {} })
  assert.equal(second.error?.code, '23505')
  assert.equal((await one<{ updated_by: string }>(db, `select updated_by from public.mkt_client_overrides where client_treatment_id = $1`, [ct.id])).updated_by, director)
})

// ------------------------------------------------------------------ briefs
test('a brief is named by the convention, versioned, and refuses what belongs to another client', async () => {
  const db = await database()
  const { lib, me, client, ct, director } = await world(db, 'BRF')

  const brief = await createBrief(me, briefFor(lib, client, ct.id))
  assert.equal(brief.code, `CA_${client.code}_BRF_A01_C01_H01_STATIC45_V01`)
  assert.deepEqual(parseCreativeName(brief.code), { agency: 'CA', client: client.code, treatment: 'BRF', angle: 'A01', concept: 'C01', hook: 'H01', format: 'static_4x5', version: 1 })
  assert.deepEqual([brief.status, brief.version, brief.created_by, brief.playbook_version, brief.offer_id, brief.offer_version, brief.prompt_code], ['draft', 1, director, 1, null, null, null])
  assert.equal(brief.title, 'The meeting — Static image 4:5 (feed)')
  assert.match(brief.content.offer, /^No offer selected\./)
  assert.match(brief.content.brand, /Tone: Calm, precise/)
  assert.match(brief.prompt, /\(4:5\)/)
  // Its first version is on the record, with what it said.
  const history = await rows<{ version: number; snapshot: { content: Record<string, string>; prompt: string } }>(db, `select version, snapshot from public.mkt_versions where entity_type = 'brief' and entity_id = $1`, [brief.id])
  assert.equal(history.length, 1)
  assert.deepEqual([history[0].version, history[0].snapshot.content, history[0].snapshot.prompt], [1, brief.content, brief.prompt])
  assert.equal(await count(db, `public.mkt_activity where action = 'brief.created' and entity_id = $1 and actor_id = $2 and client_id = $3`, [brief.id, director, client.id]), 1)

  // The same concept, hook and format again: the next version in the code. Another format starts its own count.
  assert.equal((await createBrief(me, briefFor(lib, client, ct.id))).code, `CA_${client.code}_BRF_A01_C01_H01_STATIC45_V02`)
  assert.equal((await createBrief(me, briefFor(lib, client, ct.id))).code, `CA_${client.code}_BRF_A01_C01_H01_STATIC45_V03`)
  assert.equal((await createBrief(me, briefFor(lib, client, ct.id, { format: 'ugc_video' }))).code, `CA_${client.code}_BRF_A01_C01_H01_UGC_V01`)
  assert.equal((await createBrief(me, briefFor(lib, client, ct.id, { hookId: null, hookText: 'Свой хук' }))).code, `CA_${client.code}_BRF_A01_C01_STATIC45_V01`)
  // The short code C01 exists under two angles; the angle in the name tells them apart. (A02-C01 needs verified financing,
  // which this client does not have: it is held, so it is briefed by an approver who says they know - see marketing-held.test.mts.)
  assert.equal((await createBrief(me, briefFor(lib, client, ct.id, { conceptId: lib.concept['BRF-A02-C01'], angleId: lib.angle['BRF-A02'], hookId: null, format: 'static_1x1', acknowledgeHeld: true, canApprove: true }))).code, `CA_${client.code}_BRF_A02_C01_STATIC11_V01`)

  // An offer: this client's is used and its version recorded; another client's is refused.
  const other = await mktClient(db)
  const otherCt = await assignTreatment(me, other.id, lib.treatmentId, TODAY, { tasks: false })
  const offer = async (clientId: string) => (await one<{ id: string }>(db, `insert into public.mkt_offers (client_id, title, body, version) values ($1, 'Free scan consultation', '{"includes":"3D scan"}', 3) returning id`, [clientId])).id
  const mine = await offer(client.id)
  const theirs = await offer(other.id)
  const withOffer = await createBrief(me, briefFor(lib, client, ct.id, { offerId: mine, format: 'carousel' }))
  assert.deepEqual([withOffer.offer_id, withOffer.offer_version], [mine, 3])
  assert.match(withOffer.content.offer, /^Free scan consultation \(v3\)\nWhat the consultation includes: 3D scan$/)
  const briefs = await count(db, `public.mkt_briefs where client_id = $1`, [client.id])
  await assert.rejects(createBrief(me, briefFor(lib, client, ct.id, { offerId: theirs })), (e: Error) => e instanceof MarketingError && /offer belongs to another client/.test(e.message))
  // Another client's treatment row, another client's own concept, a hook of a different concept: all refused, nothing written.
  await assert.rejects(createBrief(me, briefFor(lib, client, otherCt.id)), MarketingError)
  const foreign = await one<{ id: string }>(db, `insert into public.mkt_concepts (playbook_id, client_id, code, short_code, title) values ($1, $2, 'BRF-A01-C80', 'C80', 'Other clinic only') returning id`, [lib.playbookId, other.id])
  await assert.rejects(createBrief(me, briefFor(lib, client, ct.id, { conceptId: foreign.id, hookId: null })), (e: Error) => e instanceof MarketingError && /concept belongs to another client/.test(e.message))
  await assert.rejects(createBrief(me, briefFor(lib, client, ct.id, { hookId: lib.hook['BRF-A02-C01/H01'] })), (e: Error) => e instanceof MarketingError && /hook belongs to another concept/.test(e.message))
  await assert.rejects(createBrief(me, briefFor(lib, client, ct.id, { conceptId: crypto.randomUUID() })), MarketingError)
  assert.equal(await count(db, `public.mkt_briefs where client_id = $1`, [client.id]), briefs)
  // The client that owns the concept may brief it.
  assert.equal((await createBrief(me, briefFor(lib, other, otherCt.id, { conceptId: foreign.id, hookId: null }))).code, `CA_${other.code}_BRF_A01_C80_STATIC45_V01`)
})

test('editing a brief is a new version, and an approved brief that is edited is a draft again', async () => {
  const db = await database()
  const { lib, me, client, ct, director } = await world(db, 'EDT')
  const brief = await createBrief(me, briefFor(lib, client, ct.id))

  // Nothing changed: nothing recorded.
  const same = await editBrief(me, brief.id, brief.content, false)
  assert.equal(same.version, 1)
  assert.equal(await count(db, `public.mkt_versions where entity_type = 'brief' and entity_id = $1`, [brief.id]), 1)

  const edited = await editBrief(me, brief.id, { ...brief.content, core_message: 'По-ясно послание' }, false)
  assert.deepEqual([edited.version, edited.status, edited.prompt], [2, 'draft', brief.prompt])
  const v2 = await one<{ snapshot: { content: Record<string, string> } }>(db, `select snapshot from public.mkt_versions where entity_type = 'brief' and entity_id = $1 and version = 2`, [brief.id])
  assert.equal(v2.snapshot.content.core_message, 'По-ясно послание')
  // Version 1 on the record still says what version 1 said.
  const v1 = await one<{ snapshot: { content: Record<string, string> } }>(db, `select snapshot from public.mkt_versions where entity_type = 'brief' and entity_id = $1 and version = 1`, [brief.id])
  assert.equal(v1.snapshot.content.core_message, brief.content.core_message)

  // Approved, then edited: it needs approving again, and nobody is on record as having approved the new text.
  const approve = await me.from('mkt_briefs').update({ status: 'approved', approved_by: director }).eq('id', brief.id).select().single()
  assert.equal(approve.error, null)
  assert.equal((approve.data as { status: string }).status, 'approved')
  const reopened = await editBrief(me, brief.id, { ...edited.content, hook: 'Нов хук' }, true)
  assert.deepEqual([reopened.version, reopened.status, reopened.approved_by], [3, 'draft', null])
  assert.match(reopened.prompt, /Нов хук/)
  // Sent for review, then edited: back to draft too.
  await me.from('mkt_briefs').update({ status: 'in_review' }).eq('id', brief.id).select()
  assert.equal((await editBrief(me, brief.id, reopened.content, false, 'A prompt typed by hand')).status, 'draft')
  assert.equal((await one<{ prompt: string }>(db, `select prompt from public.mkt_briefs where id = $1`, [brief.id])).prompt, 'A prompt typed by hand')
  assert.equal(await count(db, `public.mkt_versions where entity_type = 'brief' and entity_id = $1`, [brief.id]), 4)
  await assert.rejects(editBrief(me, crypto.randomUUID(), {}, false), MarketingError)
})

// ------------------------------------------------------------------ assets
test('an asset inherits from its brief, the same file is not stored twice for a client, and versions count up', async () => {
  const db = await database()
  const { lib, me, client, ct, director } = await world(db, 'AST')
  const brief = await createBrief(me, briefFor(lib, client, ct.id, { format: 'video_9x16' }))
  const file = (o: Partial<Parameters<typeof recordAsset>[1]> = {}) => ({ clientId: client.id, title: 'Cut', kind: 'video', source: 'upload' as const, storagePath: `c/${crypto.randomUUID()}.mp4`, ...o })

  const { asset, duplicateOf } = await recordAsset(me, file({ briefId: brief.id, sha256: 'a'.repeat(64) }))
  assert.equal(duplicateOf, null)
  assert.deepEqual([asset.concept_id, asset.angle_id, asset.hook_id, asset.brief_id, asset.format, asset.code, asset.version, asset.status, asset.prompt, asset.created_by],
    [lib.concept['AST-A01-C01'], lib.angle['AST-A01'], lib.hook['AST-A01-C01/H01'], brief.id, 'video_9x16', `CA_${client.code}_AST_A01_C01_H01_VIDEO916_V01`, 1, 'draft', brief.prompt, director])
  // A second file made from the same brief is the next execution of it.
  const second = await recordAsset(me, file({ briefId: brief.id, sha256: 'b'.repeat(64) }))
  assert.deepEqual([second.asset.code, second.asset.version], [`CA_${client.code}_AST_A01_C01_H01_VIDEO916_V02`, 2])

  // The same bytes for the same client: reported, not stored.
  const before = await count(db, `public.mkt_assets where client_id = $1`, [client.id])
  const dup = await recordAsset(me, file({ title: 'Same file again', sha256: 'a'.repeat(64) }))
  assert.equal(dup.duplicateOf?.id, asset.id)
  assert.equal(dup.asset.id, asset.id)
  assert.equal(await count(db, `public.mkt_assets where client_id = $1`, [client.id]), before)

  // The same bytes for other clients are theirs to keep - however many of them have it.
  for (let i = 0; i < 6; i++) {
    const other = await mktClient(db)
    const stored = await recordAsset(me, file({ clientId: other.id, sha256: 'c'.repeat(64) }))
    assert.equal(stored.duplicateOf, null)
    assert.equal(stored.asset.client_id, other.id)
  }
  const first = await recordAsset(me, file({ sha256: 'c'.repeat(64) }))
  assert.equal(first.duplicateOf, null)
  // Six other clients hold this file; this client's own copy is still found among them.
  assert.equal((await recordAsset(me, file({ sha256: 'c'.repeat(64) }))).duplicateOf?.id, first.asset.id)
  assert.equal(await count(db, `public.mkt_assets where sha256 = $1`, ['c'.repeat(64)]), 7)
  // An archived copy does not block uploading it again.
  await db.query(`update public.mkt_assets set status = 'archived' where id = $1`, [first.asset.id])
  assert.equal((await recordAsset(me, file({ sha256: 'c'.repeat(64) }))).duplicateOf, null)

  // A new version of an existing asset: same name, next number, pointing at what it replaces.
  const v3 = await recordAsset(me, file({ parentId: second.asset.id, title: 'Recut' }))
  assert.deepEqual([v3.asset.version, v3.asset.parent_id, v3.asset.code, v3.asset.concept_id, v3.asset.brief_id, v3.asset.format],
    [3, second.asset.id, `CA_${client.code}_AST_A01_C01_H01_VIDEO916_V03`, lib.concept['AST-A01-C01'], brief.id, 'video_9x16'])
  // A file is a file: with neither a stored path nor a link there is nothing to record.
  await assert.rejects(recordAsset(me, { clientId: client.id, title: 'Nothing', kind: 'image', source: 'upload' }), MarketingError)
  // A loose file with no brief has no code and inherits nothing.
  const loose = await recordAsset(me, { clientId: client.id, title: 'Logo', kind: 'logo', source: 'external_link', externalUrl: 'https://files.example.test/logo.svg' })
  assert.deepEqual([loose.asset.code, loose.asset.concept_id, loose.asset.version, loose.asset.source], [null, null, 1, 'external_link'])
})

test('the database refuses to approve an asset without confirmed rights, or a patient image without a consent reference', async () => {
  const db = await database()
  const { lib, me, client, ct } = await world(db, 'RGT')
  const brief = await createBrief(me, briefFor(lib, client, ct.id))
  const make = async (o: Record<string, unknown>) => (await recordAsset(me, { clientId: client.id, briefId: brief.id, title: 'Image', kind: 'image', source: 'generated', storagePath: `c/${crypto.randomUUID()}.png`, ...o })).asset
  const set = (id: string, patch: Record<string, unknown>) => me.from('mkt_assets').update(patch).eq('id', id).select().single()
  const status = async (id: string) => (await one<{ status: string }>(db, `select status from public.mkt_assets where id = $1`, [id])).status

  const unconfirmed = await make({})
  for (const target of ['approved', 'ready']) {
    const refused = await set(unconfirmed.id, { status: target })
    assert.equal(refused.error?.code, '23514', target)
    assert.match(refused.error!.message!, /usage rights are not confirmed/)
  }
  assert.equal(await status(unconfirmed.id), 'draft')
  // Review is not approval: it can be sent for review with the question still open.
  assert.equal((await set(unconfirmed.id, { status: 'in_review' })).error, null)
  // Confirming rights and approving in one step is fine.
  assert.equal((await set(unconfirmed.id, { status: 'approved', rights_confirmed: true })).error, null)
  // ...and withdrawing the confirmation from an approved asset does not leave it approved: it is a draft again (0039).
  assert.equal((await set(unconfirmed.id, { rights_confirmed: false })).error, null)
  assert.equal(await status(unconfirmed.id), 'draft')
  // It cannot be approved again until the rights are confirmed again.
  assert.equal((await set(unconfirmed.id, { status: 'approved' })).error?.code, '23514')

  const patient = await make({ rightsConfirmed: true, containsPatient: true })
  for (const ref of [undefined, '', '   ']) {
    const refused = await set(patient.id, ref === undefined ? { status: 'approved' } : { status: 'approved', patient_consent_ref: ref })
    assert.equal(refused.error?.code, '23514')
    assert.match(refused.error!.message!, /patient image needs a consent reference/)
  }
  assert.equal(await status(patient.id), 'draft')
  assert.equal((await set(patient.id, { status: 'approved', patient_consent_ref: 'Consent form 2026-114' })).error, null)
  assert.equal(await status(patient.id), 'approved')

  // The rule is the database's, so it holds for a row inserted already approved, and for the service role too.
  const direct = await me.from('mkt_assets').insert({ client_id: client.id, title: 'Shortcut', kind: 'image', status: 'approved', storage_path: 'x' })
  assert.equal(direct.error?.code, '23514')
  const worker = await as(db).from('mkt_assets').insert({ client_id: client.id, title: 'Shortcut', kind: 'patient', status: 'ready', rights_confirmed: true, contains_patient: true, storage_path: 'x' })
  assert.equal(worker.error?.code, '23514')
})

// ------------------------------------------------------------- performance
const SHEET = ['Day', 'Campaign name', 'Campaign ID', 'Ad set name', 'Ad name', 'Ad ID', 'Amount spent (EUR)', 'Impressions', 'Reach', 'Link clicks', 'Landing page views', 'Leads']
const planOf = (...lines: (string | number)[][]) => planPerformanceImport([SHEET, ...lines.map((l) => l.map(String))], guessMapping(SHEET))

test('a performance import creates what it does not know, links ads by name, and a second run changes nothing', async () => {
  const db = await database()
  const { lib, me, client } = await world(db, 'IMP')
  const ours = `CA_${client.code}_IMP_A01_C01_H02_STATIC45_V01`
  const financed = `CA_${client.code}_IMP_A02_C01_STATIC11_V01`
  const file = () => planOf(
    ['2020-10-01', 'Leads Sofia', 'cmp_1', 'Broad', ours, 'ad_1', '10.50', 1000, 800, 20, 15, 2],
    ['2020-10-02', 'Leads Sofia', 'cmp_1', 'Broad', ours, 'ad_1', '12.00', 1200, 900, 25, 18, 3],
    ['2020-10-01', 'Leads Sofia', 'cmp_1', 'Broad', 'Summer promo final v2', 'ad_2', '5.00', 400, 300, 4, '', ''],
    ['2020-10-01', 'Leads Sofia', 'cmp_1', 'Broad', financed, 'ad_3', '3.00', 0, '', 0, '', ''],
    ['2020-10-01', 'Awareness', 'cmp_2', '', '', '', '7.25', 5000, 4000, 30, '', ''],
    ['31.02.2020', 'Awareness', 'cmp_2', '', '', '', '1', 1, '', '', '', ''],
  )

  const first = await importPerformance(me, client.id, file(), 'october.csv')
  assert.deepEqual([first.campaignsCreated, first.adsCreated, first.rows, first.errors], [2, 3, 5, 1])

  const imported = await one<{ kind: string; status: string; rows_total: number; rows_ok: number; rows_error: number; errors: { line: number }[]; filename: string }>(db, `select * from public.mkt_imports where id = $1`, [first.importId])
  assert.deepEqual([imported.kind, imported.status, imported.rows_total, imported.rows_ok, imported.rows_error, imported.filename], ['performance', 'done', 6, 5, 1, 'october.csv'])
  assert.deepEqual(imported.errors.map((e) => e.line), [7])

  // Unknown campaigns and ads exist now, and say where they came from.
  const campaigns = await rows<{ name: string; external_id: string; data_source: string; import_id: string }>(db, `select name, external_id, data_source, import_id from public.mkt_campaigns where client_id = $1 order by name`, [client.id])
  assert.deepEqual(campaigns, [
    { name: 'Awareness', external_id: 'cmp_2', data_source: 'import', import_id: first.importId },
    { name: 'Leads Sofia', external_id: 'cmp_1', data_source: 'import', import_id: first.importId },
  ])
  const ads: Record<string, Record<string, string | null>> = Object.fromEntries((await rows<Record<string, string | null>>(db,
    `select external_id, status_source, import_id, adset_name, concept_id, angle_id, hook_id, delivery_status, publication_status, first_delivery_on::text, last_delivery_on::text from public.mkt_ads where client_id = $1`, [client.id])).map((a) => [a.external_id, a]))
  assert.deepEqual(Object.keys(ads).sort(), ['ad_1', 'ad_2', 'ad_3'])
  for (const a of Object.values(ads)) assert.deepEqual([a.status_source, a.import_id, a.adset_name], ['import', first.importId, 'Broad'])
  // Our own name is read back into its concept, angle and hook...
  assert.deepEqual([ads.ad_1.concept_id, ads.ad_1.angle_id, ads.ad_1.hook_id], [lib.concept['IMP-A01-C01'], lib.angle['IMP-A01'], lib.hook['IMP-A01-C01/H02']])
  // ...the angle in the name decides between two concepts that share the short code C01...
  assert.deepEqual([ads.ad_3.concept_id, ads.ad_3.angle_id, ads.ad_3.hook_id], [lib.concept['IMP-A02-C01'], lib.angle['IMP-A02'], null])
  // ...and a name that is not ours is left unclassified rather than guessed at.
  assert.deepEqual([ads.ad_2.concept_id, ads.ad_2.angle_id, ads.ad_2.hook_id], [null, null, null])

  // Old figures: the ads that were served are known to have stopped, the one never served says nothing.
  assert.deepEqual([ads.ad_1.delivery_status, ads.ad_1.first_delivery_on, ads.ad_1.last_delivery_on], ['stopped', '2020-10-01', '2020-10-02'])
  assert.equal(ads.ad_2.delivery_status, 'stopped')
  assert.deepEqual([ads.ad_3.delivery_status, ads.ad_3.publication_status, ads.ad_3.first_delivery_on], ['unknown', 'unknown', null])

  const figures = () => one<{ n: number; spend: string; impressions: string; clicks: string }>(db, `select count(*)::int n, sum(spend)::text spend, sum(impressions)::text impressions, sum(clicks)::text clicks from public.mkt_performance where client_id = $1`, [client.id])
  assert.deepEqual(await figures(), { n: 5, spend: '37.75', impressions: '7600', clicks: '79' })
  // The campaign-level row has no ad; optional figures the file left blank are unknown, not zero.
  assert.deepEqual(await one(db, `select ad_id, reach::int, landing_views, platform_leads, source from public.mkt_performance p join public.mkt_campaigns c on c.id = p.campaign_id where c.external_id = 'cmp_2' and p.client_id = $1`, [client.id]),
    { ad_id: null, reach: 4000, landing_views: null, platform_leads: null, source: 'import' })

  // The same file again: no new campaign, no new ad, the same figures - not twice the figures.
  const second = await importPerformance(me, client.id, file(), 'october.csv')
  assert.deepEqual([second.campaignsCreated, second.adsCreated, second.rows], [0, 0, 5])
  assert.deepEqual(await figures(), { n: 5, spend: '37.75', impressions: '7600', clicks: '79' })
  assert.equal(await count(db, `public.mkt_campaigns where client_id = $1`, [client.id]), 2)
  assert.equal(await count(db, `public.mkt_ads where client_id = $1`, [client.id]), 3)
  // A corrected figure for a day already on file replaces it.
  await importPerformance(me, client.id, planOf(['2020-10-01', 'Leads Sofia', 'cmp_1', 'Broad', ours, 'ad_1', '11.50', 1100, 800, 21, 15, 2]), 'correction.csv')
  assert.deepEqual(await figures(), { n: 5, spend: '38.75', impressions: '7700', clicks: '80' })

  // Another client's import of the same file is that client's own campaigns and ads.
  const other = await mktClient(db)
  const theirs = await importPerformance(me, other.id, file(), 'october.csv')
  assert.deepEqual([theirs.campaignsCreated, theirs.adsCreated], [2, 3])
  assert.deepEqual(await figures(), { n: 5, spend: '38.75', impressions: '7700', clicks: '80' })
  // No treatment assigned there, so even a name in our convention is not linked to anything.
  assert.equal(await count(db, `public.mkt_ads where client_id = $1 and concept_id is not null`, [other.id]), 0)
  await assert.rejects(importPerformance(me, crypto.randomUUID(), file(), 'x.csv'), MarketingError)
})

test('a file with ad names and no campaign column imports once, however often it is run', async () => {
  const db = await database()
  const { me, client } = await world(db, 'ADO')
  const header = ['Day', 'Ad name', 'Amount spent', 'Impressions']
  const file = () => planPerformanceImport([header, ['2020-10-01', 'Promo A', '10', '1000'], ['2020-10-02', 'Promo A', '10', '1000'], ['2020-10-01', 'Promo B', '5', '500']], guessMapping(header))
  assert.deepEqual(file().missing, [])

  const first = await importPerformance(me, client.id, file(), 'ads-only.csv')
  // One holding campaign for the lot, not one per row.
  assert.deepEqual([first.campaignsCreated, first.adsCreated], [1, 2])
  const second = await importPerformance(me, client.id, file(), 'ads-only.csv')
  assert.deepEqual([second.campaignsCreated, second.adsCreated], [0, 0])
  assert.deepEqual(await rows(db, `select name from public.mkt_campaigns where client_id = $1`, [client.id]), [{ name: 'Imported campaign' }])
  assert.equal(await count(db, `public.mkt_ads where client_id = $1`, [client.id]), 2)
  assert.deepEqual(await one(db, `select count(*)::int n, sum(spend)::text spend from public.mkt_performance where client_id = $1`, [client.id]), { n: 3, spend: '25.00' })
})

test('delivery is read from recency of the figures, moves on with them, and leaves a status a person set', async () => {
  const db = await database()
  const { me, client, director } = await world(db, 'DLV')
  await importPerformance(me, client.id, planOf(
    ['2026-10-01', 'Leads', 'c1', '', 'Imported ad', 'a1', '10', 1000, '', 10, '', ''],
    ['2026-10-02', 'Leads', 'c1', '', 'Imported ad', 'a1', '10', 1000, '', 10, '', ''],
  ), 'f.csv')
  const campaign = await one<{ id: string }>(db, `select id from public.mkt_campaigns where client_id = $1`, [client.id])
  // Two ads a person set up: one whose status they recorded, one they left unknown.
  const manual = async (name: string, publication: string, delivery: string) => {
    const ad = await one<{ id: string }>(db, `insert into public.mkt_ads (client_id, campaign_id, name, publication_status, delivery_status, status_source, status_confirmed_by, status_confirmed_at)
      values ($1, $2, $3, $4, $5, 'manual', $6, now()) returning id`, [client.id, campaign.id, name, publication, delivery, director])
    await db.query(`insert into public.mkt_performance (client_id, campaign_id, ad_id, day, spend, impressions, source) values ($1, $2, $3, '2026-10-02', 5, 500, 'manual')`, [client.id, campaign.id, ad.id])
    return ad.id
  }
  const confirmed = await manual('Paused by the clinic', 'paused', 'no_delivery')
  const unknown = await manual('Set up, state unknown', 'not_published', 'unknown')
  const state = async (where: string, arg: string) => {
    const a = await one<Record<string, unknown>>(db, `select publication_status, delivery_status, status_source, first_delivery_on::text, last_delivery_on::text from public.mkt_ads where ${where} = $1`, [arg])
    return [a.publication_status, a.delivery_status, a.status_source, a.first_delivery_on, a.last_delivery_on]
  }

  // The day after the last figure: served within three days, so delivering - and therefore published.
  await markDelivery(me, client.id, '2026-10-03')
  assert.deepEqual(await state('external_id', 'a1'), ['published', 'delivering', 'import', '2026-10-01', '2026-10-02'])
  await markDelivery(me, client.id, '2026-10-05')
  assert.equal((await state('external_id', 'a1'))[1], 'delivering')
  // What the person recorded stands. Only the dates, which are facts from the figures, are filled in.
  assert.deepEqual(await state('id', confirmed), ['paused', 'no_delivery', 'manual', '2026-10-02', '2026-10-02'])
  // What nobody had recorded is derived, and is marked as derived rather than left looking like a person's word.
  assert.deepEqual(await state('id', unknown), ['published', 'delivering', 'import', '2026-10-02', '2026-10-02'])

  // Four days and more without a figure: stopped. Publication is not un-said; it was published.
  await markDelivery(me, client.id, '2026-10-06')
  assert.deepEqual(await state('external_id', 'a1'), ['published', 'stopped', 'import', '2026-10-01', '2026-10-02'])
  // The ad derived from "unknown" follows the figures too; it is not frozen at the first answer.
  assert.deepEqual((await state('id', unknown)).slice(0, 2), ['published', 'stopped'])
  assert.deepEqual((await state('id', confirmed)).slice(0, 3), ['paused', 'no_delivery', 'manual'])

  // New figures arrive: delivering again, the first day of delivery unchanged.
  await importPerformance(me, client.id, planOf(['2026-10-20', 'Leads', 'c1', '', 'Imported ad', 'a1', '10', 1000, '', 10, '', '']), 'g.csv')
  await markDelivery(me, client.id, '2026-10-21')
  assert.deepEqual(await state('external_id', 'a1'), ['published', 'delivering', 'import', '2026-10-01', '2026-10-20'])
  // A day with spend and no impressions is not delivery.
  await importPerformance(me, client.id, planOf(['2026-10-25', 'Leads', 'c1', '', 'Imported ad', 'a1', '10', 0, '', 0, '', '']), 'h.csv')
  await markDelivery(me, client.id, '2026-10-26')
  assert.deepEqual((await state('external_id', 'a1')).slice(1), ['stopped', 'import', '2026-10-01', '2026-10-20'])
})

test('rolling an import back removes what it created and leaves everything else', async () => {
  const db = await database()
  const { me, client } = await world(db, 'RBK')
  const first = await importPerformance(me, client.id, planOf(['2020-10-01', 'Kept', 'k1', '', 'Kept ad', 'ka', '10', 1000, '', 10, '', '']), 'first.csv')
  const second = await importPerformance(me, client.id, planOf(
    ['2020-11-01', 'Mistake', 'm1', '', 'Wrong ad', 'ma', '99', 9000, '', 90, '', ''],
    ['2020-11-01', 'Kept', 'k1', '', 'Second wrong ad', 'mb', '1', 100, '', 1, '', ''],
    ['2020-11-01', 'Kept', 'k1', '', 'Kept ad', 'ka', '2', 200, '', 2, '', ''],
  ), 'second.csv')
  assert.deepEqual([second.campaignsCreated, second.adsCreated], [1, 2])
  assert.equal(await count(db, `public.mkt_performance where client_id = $1`, [client.id]), 4)

  await rollbackImport(me, second.importId)
  assert.deepEqual(await rows(db, `select name from public.mkt_campaigns where client_id = $1`, [client.id]), [{ name: 'Kept' }])
  assert.deepEqual(await rows(db, `select name from public.mkt_ads where client_id = $1`, [client.id]), [{ name: 'Kept ad' }])
  // The first import's figure is untouched; the day the second added to the same ad is gone with it.
  assert.deepEqual(await rows(db, `select day::text, spend::text, import_id from public.mkt_performance where client_id = $1`, [client.id]), [{ day: '2020-10-01', spend: '10.00', import_id: first.importId }])
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_imports where id = $1`, [second.importId])).status, 'rolled_back')
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_imports where id = $1`, [first.importId])).status, 'done')
  assert.equal(await count(db, `public.mkt_activity where action = 'import.rolled_back' and entity_id = $1`, [second.importId]), 1)
  // Rolling back twice, or something that does not exist, does nothing and logs nothing more.
  await rollbackImport(me, second.importId)
  await rollbackImport(me, crypto.randomUUID())
  assert.equal(await count(db, `public.mkt_activity where action = 'import.rolled_back'  and entity_id = $1`, [second.importId]), 1)
  assert.equal(await count(db, `public.mkt_performance where client_id = $1`, [client.id]), 1)
})

// ------------------------------------------------------------------ matrix
test('the matrix derives each client\'s cell from that client\'s own records', async () => {
  const db = await database()
  const lib = await library(db, 'MTX')
  const director = await staff(db, 'director')
  const me = as(db, director)
  const verified = await mktClient(db, { name: 'Alpha Dental', verifiedFacts: ['financing'] })
  const unverified = await mktClient(db, { name: 'Beta Dental' })
  const ctA = await assignTreatment(me, verified.id, lib.treatmentId, TODAY, { tasks: false })
  const ctB = await assignTreatment(me, unverified.id, lib.treatmentId, TODAY, { tasks: false })
  const load = async (filter: Parameters<typeof loadMatrix>[1] = {}) => {
    const m = await loadMatrix(me, { treatmentId: lib.treatmentId, ...filter }, NOW)
    assert.equal(m.treatments.length, 1)
    return m.treatments[0]
  }
  const cellOf = (t: Awaited<ReturnType<typeof load>>, angle: string, concept: string, clientId: string) =>
    t.angles.find((a) => a.angle.code === angle)!.concepts.find((c) => c.concept.code === concept)!.cells[clientId]

  let t = await load()
  assert.deepEqual(t.columns.map((c) => c.client.name), ['Alpha Dental', 'Beta Dental'])
  assert.deepEqual(t.angles.map((a) => a.angle.code), ['MTX-A01', 'MTX-A02', 'MTX-A03'])
  // Nothing made yet: every cell is not planned and untested.
  for (const a of t.angles) for (const c of a.concepts) for (const id of [verified.id, unverified.id]) assert.deepEqual([c.cells[id].operational, c.cells[id].evidence], ['not_planned', 'untested'])
  // The concept that needs verified financing applies to the client that verified it, and is held for review for the other.
  assert.deepEqual([cellOf(t, 'MTX-A02', 'MTX-A02-C01', verified.id).applicability, cellOf(t, 'MTX-A02', 'MTX-A02-C01', verified.id).applicabilityReason], ['applicable', null])
  assert.deepEqual([cellOf(t, 'MTX-A02', 'MTX-A02-C01', unverified.id).applicability, cellOf(t, 'MTX-A02', 'MTX-A02-C01', unverified.id).applicabilityReason], ['requires_review', 'Needs verified: financing terms'])
  assert.equal(t.angles[1].cells[verified.id].applicability, 'applicable')
  assert.equal(t.angles[1].cells[unverified.id].applicability, 'requires_review')
  // A concept that serves two angles appears under both, marked primary under its home.
  assert.equal(t.angles[0].concepts.find((c) => c.concept.code === 'MTX-A01-C02')!.primary, true)
  assert.equal(t.angles[2].concepts.find((c) => c.concept.code === 'MTX-A01-C02')!.primary, false)

  // Work for ONE client, step by step. The other client's cell must not move.
  const conceptId = lib.concept['MTX-A01-C01']
  const brief = await createBrief(me, briefFor(lib, verified, ctA.id))
  t = await load()
  assert.equal(cellOf(t, 'MTX-A01', 'MTX-A01-C01', verified.id).operational, 'brief_created')
  const { asset } = await recordAsset(me, { clientId: verified.id, briefId: brief.id, title: 'Image', kind: 'image', source: 'generated', storagePath: 'm/1.png', rightsConfirmed: true })
  t = await load()
  assert.deepEqual([cellOf(t, 'MTX-A01', 'MTX-A01-C01', verified.id).operational, cellOf(t, 'MTX-A01', 'MTX-A01-C01', verified.id).creatives], ['in_production', 1])
  await me.from('mkt_assets').update({ status: 'in_review' }).eq('id', asset.id).select()
  assert.equal(cellOf(await load(), 'MTX-A01', 'MTX-A01-C01', verified.id).operational, 'awaiting_review')
  await me.from('mkt_assets').update({ status: 'approved' }).eq('id', asset.id).select()
  assert.equal(cellOf(await load(), 'MTX-A01', 'MTX-A01-C01', verified.id).operational, 'approved')

  const campaign = await one<{ id: string }>(db, `insert into public.mkt_campaigns (client_id, name) values ($1, 'Leads') returning id`, [verified.id])
  const ad = await one<{ id: string }>(db, `insert into public.mkt_ads (client_id, campaign_id, name, concept_id, publication_status, delivery_status) values ($1, $2, 'Ad', $3, 'published', 'no_delivery') returning id`, [verified.id, campaign.id, conceptId])
  // Published and not seen delivering is "published".
  assert.deepEqual([cellOf(await load(), 'MTX-A01', 'MTX-A01-C01', verified.id).operational, cellOf(await load(), 'MTX-A01', 'MTX-A01-C01', verified.id).activeAds], ['published', 0])
  await db.query(`update public.mkt_ads set delivery_status = 'delivering' where id = $1`, [ad.id])
  assert.deepEqual([cellOf(await load(), 'MTX-A01', 'MTX-A01-C01', verified.id).operational, cellOf(await load(), 'MTX-A01', 'MTX-A01-C01', verified.id).activeAds], ['active_delivery', 1])

  // An experiment: running is "insufficient data"; evaluated, it is what the evaluation said. Operational status is unaffected by either.
  const experiment = await one<{ id: string }>(db, `insert into public.mkt_experiments (client_id, client_treatment_id, concept_id, angle_id, title, category, status) values ($1, $2, $3, $4, 'Meeting concept', 'concept', 'running') returning id`, [verified.id, ctA.id, conceptId, lib.angle['MTX-A01']])
  let mine = cellOf(await load(), 'MTX-A01', 'MTX-A01-C01', verified.id)
  assert.deepEqual([mine.operational, mine.evidence, mine.runningExperiments], ['active_delivery', 'insufficient_data', 1])
  await db.query(`update public.mkt_experiments set status = 'completed', evidence_status = 'promising', evaluated_at = $2 where id = $1`, [experiment.id, '2026-11-20T10:00:00Z'])
  t = await load()
  mine = cellOf(t, 'MTX-A01', 'MTX-A01-C01', verified.id)
  assert.deepEqual([mine.operational, mine.evidence, mine.completedExperiments, mine.runningExperiments, mine.lastTested?.slice(0, 10)], ['active_delivery', 'promising', 1, 0, '2026-11-20'])
  // The angle follows its furthest-along concept; the other client is exactly where it started.
  assert.deepEqual([t.angles[0].cells[verified.id].operational, t.angles[0].cells[verified.id].evidence], ['active_delivery', 'promising'])
  const theirs = cellOf(t, 'MTX-A01', 'MTX-A01-C01', unverified.id)
  assert.deepEqual([theirs.operational, theirs.evidence, theirs.creatives, theirs.activeAds, theirs.completedExperiments], ['not_planned', 'untested', 0, 0, 0])
  assert.deepEqual([t.angles[0].cells[unverified.id].operational, t.angles[0].cells[unverified.id].evidence], ['not_planned', 'untested'])
  // Evidence ages: read 90 days later with nothing new run, it needs retesting.
  const later = await loadMatrix(me, { treatmentId: lib.treatmentId }, '2027-02-20T10:00:00.000Z')
  assert.equal(later.staleDays, 60)
  assert.equal(cellOf(later.treatments[0], 'MTX-A01', 'MTX-A01-C01', verified.id).evidence, 'needs_retesting')

  // A concept one client's work produced is a row with a cell for that client only.
  const own = await one<{ id: string }>(db, `insert into public.mkt_concepts (playbook_id, client_id, code, short_code, title, origin) values ($1, $2, 'MTX-A01-C50', 'C50', 'Alpha only', 'team') returning id`, [lib.playbookId, verified.id])
  await db.query(`insert into public.mkt_concept_angles (concept_id, angle_id, is_primary) values ($1, $2, true)`, [own.id, lib.angle['MTX-A01']])
  t = await load()
  assert.deepEqual(Object.keys(t.angles[0].concepts.find((c) => c.concept.code === 'MTX-A01-C50')!.cells), [verified.id])

  // A person's decisions sit on top: not applicable for one client, planned for another, and a manual status with its reason.
  await db.query(`insert into public.mkt_client_overrides (client_treatment_id, entity_type, entity_id, applicability, applicability_reason, fields) values
    ($1, 'concept', $3, 'not_applicable', 'Clinic does not want speed claims', '{}'), ($2, 'concept', $3, null, null, '{"planned":"yes"}')`, [ctA.id, ctB.id, lib.concept['MTX-A03-C01']])
  await db.query(`insert into public.mkt_client_overrides (client_treatment_id, entity_type, entity_id, manual_evidence, manual_reason) values ($1, 'concept', $2, 'unsuccessful', 'Ran before we kept records')`, [ctB.id, conceptId])
  t = await load()
  assert.deepEqual([cellOf(t, 'MTX-A03', 'MTX-A03-C01', verified.id).applicability, cellOf(t, 'MTX-A03', 'MTX-A03-C01', verified.id).applicabilityReason], ['not_applicable', 'Clinic does not want speed claims'])
  assert.equal(cellOf(t, 'MTX-A03', 'MTX-A03-C01', unverified.id).operational, 'planned')
  assert.deepEqual([cellOf(t, 'MTX-A01', 'MTX-A01-C01', unverified.id).evidence, cellOf(t, 'MTX-A01', 'MTX-A01-C01', unverified.id).manual], ['unsuccessful', { operational: false, evidence: true, reason: 'Ran before we kept records' }])
  assert.equal(cellOf(t, 'MTX-A01', 'MTX-A01-C01', verified.id).evidence, 'promising')

  // Filtered to one client there is one column; an archived client or treatment row has none.
  assert.deepEqual((await load({ clientId: unverified.id })).columns.map((c) => c.client.id), [unverified.id])
  await db.query(`update public.mkt_clients set status = 'archived' where id = $1`, [unverified.id])
  assert.deepEqual((await load()).columns.map((c) => c.client.id), [verified.id])
  await db.query(`update public.mkt_client_treatments set status = 'archived' where id = $1`, [ctA.id])
  assert.deepEqual((await loadMatrix(me, { treatmentId: lib.treatmentId }, NOW)).treatments, [])
})

// -------------------------------------------------------------- experiments
test('evaluating an experiment completes it, freezes its figures and records one observation and one next action', async () => {
  const db = await database()
  const { lib, me, client, ct, director } = await world(db, 'EXP')
  const owner = await staff(db, 'analyst')
  const experiment = await one<{ id: string }>(db, `insert into public.mkt_experiments (client_id, client_treatment_id, concept_id, angle_id, title, category, design, confounders, status, owner_id)
    values ($1, $2, $3, $4, 'Meeting vs presentation', 'concept', 'observational', 'Budget doubled in week two.', 'running', $5) returning id`, [client.id, ct.id, lib.concept['EXP-A01-C01'], lib.angle['EXP-A01'], owner])
  const figures = { window: { from: '2026-10-01', to: '2026-10-31' }, variants: [{ label: 'A', spend: 310.5, impressions: 42000, leads: 21, qualified: 9 }], thresholds: { min_leads_for_promising: 8 } }
  const evaluation = { result: '21 enquiries, 9 qualified.', evidenceStatus: 'promising' as const, confidence: 'low' as const, decision: 'Keep running; add a second execution.', learning: 'Professional confidence qualifies at 43%.', nextAction: 'Brief a doctor-led version', figures }

  await assert.rejects(evaluateExperiment(me, experiment.id, { ...evaluation, result: '   ' }, director), MarketingError)
  await assert.rejects(evaluateExperiment(me, crypto.randomUUID(), evaluation, director), MarketingError)
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_experiments where id = $1`, [experiment.id])).status, 'running')

  const { learningId } = await evaluateExperiment(me, experiment.id, evaluation, director)
  const row = await one<Record<string, unknown>>(db, `select * from public.mkt_experiments where id = $1`, [experiment.id])
  assert.deepEqual([row.status, row.result, row.evidence_status, row.confidence, row.decision, row.next_action, row.evaluated_by], ['completed', evaluation.result, 'promising', 'low', evaluation.decision, evaluation.nextAction, director])
  assert.ok(row.evaluated_at)
  // The figures it was judged on are kept exactly as they were.
  assert.deepEqual(row.evaluation, figures)

  // The learning is an OBSERVATION. It is not knowledge until someone with that permission says so.
  const learning = await one<Record<string, unknown>>(db, `select * from public.mkt_learnings where id = $1`, [learningId])
  assert.deepEqual([learning.status, learning.knowledge_id, learning.experiment_id, learning.client_id, learning.treatment_id, learning.concept_id, learning.angle_id, learning.confidence],
    ['observation', null, experiment.id, client.id, lib.treatmentId, lib.concept['EXP-A01-C01'], lib.angle['EXP-A01'], 'low'])
  // An observational test says so in the learning, with what else changed.
  assert.equal(learning.limitations, 'Observational: delivery was chosen by the platform, not randomised. Budget doubled in week two.')
  assert.deepEqual(learning.dimensions, { category: 'concept', design: 'observational', evidence_status: 'promising' })
  assert.equal(await count(db, `public.mkt_knowledge where category = 'learning' and code = $1`, [`LEARN-${learningId!.slice(0, 8).toUpperCase()}`]), 0)

  const task = await one<Record<string, unknown>>(db, `select * from public.mkt_tasks where entity_type = 'experiment' and entity_id = $1`, [experiment.id])
  assert.deepEqual([task.title, task.category, task.assignee_id, task.client_id, task.status], ['Next action: Brief a doctor-led version', 'experiment', owner, client.id, 'todo'])

  // Recording the evaluation again (a correction) leaves one task and one observation, now saying the corrected thing.
  const again = await evaluateExperiment(me, experiment.id, { ...evaluation, result: '22 enquiries, 9 qualified.', evidenceStatus: 'inconclusive' }, director)
  assert.equal(again.learningId, learningId)
  assert.equal(await count(db, `public.mkt_tasks where entity_type = 'experiment' and entity_id = $1`, [experiment.id]), 1)
  assert.deepEqual(await rows(db, `select outcome, evidence, status from public.mkt_learnings where experiment_id = $1`, [experiment.id]), [{ outcome: 'Professional confidence qualifies at 43%.', evidence: '22 enquiries, 9 qualified.', status: 'observation' }])
  assert.equal((await one<{ evidence_status: string }>(db, `select evidence_status from public.mkt_experiments where id = $1`, [experiment.id])).evidence_status, 'inconclusive')

  // With no learning and no next action written, neither is invented.
  const quiet = await one<{ id: string }>(db, `insert into public.mkt_experiments (client_id, title, category, design, status) values ($1, 'Quiet', 'hook', 'controlled', 'running') returning id`, [client.id])
  assert.deepEqual(await evaluateExperiment(me, quiet.id, { ...evaluation, learning: ' ', nextAction: '' }, director), { learningId: null })
  assert.equal(await count(db, `public.mkt_learnings where experiment_id = $1`, [quiet.id]), 0)
  assert.equal(await count(db, `public.mkt_tasks where entity_id = $1`, [quiet.id]), 0)
  // A controlled test's learning does not carry the observational caveat.
  const controlled = await evaluateExperiment(me, quiet.id, evaluation, director)
  assert.equal((await one<{ limitations: string }>(db, `select limitations from public.mkt_learnings where id = $1`, [controlled.learningId])).limitations, '')

  // Promotion: one approved knowledge item that cites the experiment's outcome. Twice is still one.
  const knowledgeId = await promoteLearning(me, learningId!, director)
  const knowledge = await one<Record<string, unknown>>(db, `select * from public.mkt_knowledge where id = $1`, [knowledgeId])
  assert.deepEqual([knowledge.status, knowledge.category, knowledge.evidence_class, knowledge.approved_by, knowledge.title, knowledge.source], ['approved', 'learning', 'validated_finding', director, 'Meeting vs presentation', 'ClearAdvance experiment'])
  assert.match(String(knowledge.body), /^Outcome: Professional confidence qualifies at 43%\.\n\nEvidence: 22 enquiries, 9 qualified\./)
  assert.match(String(knowledge.body), /Limitations: Observational:/)
  assert.deepEqual(await one(db, `select status, knowledge_id from public.mkt_learnings where id = $1`, [learningId]), { status: 'approved', knowledge_id: knowledgeId })
  assert.equal(await promoteLearning(me, learningId!, director), knowledgeId)
  assert.equal(await count(db, `public.mkt_knowledge where code = $1`, [knowledge.code]), 1)
  assert.equal(await count(db, `public.mkt_activity where action = 'learning.promoted' and entity_id = $1`, [learningId]), 1)
  await assert.rejects(promoteLearning(me, crypto.randomUUID(), director), MarketingError)
  // An approved learning is a decision: evaluating the experiment once more does not rewrite it, it adds a new observation.
  const third = await evaluateExperiment(me, experiment.id, { ...evaluation, result: 'Third reading.' }, director)
  assert.notEqual(third.learningId, learningId)
  assert.match(String((await one<{ body: string }>(db, `select body from public.mkt_knowledge where id = $1`, [knowledgeId])).body), /22 enquiries/)
})

// ------------------------------------------------------------ opportunities
test('opportunities are raised from records, kept once, resolved when they stop holding and left as a person decided', async () => {
  const db = await database()
  const lib = await library(db, 'OPP')
  const director = await staff(db, 'director')
  const me = as(db, director)
  const fresh = await mktClient(db, { name: 'Gamma Dental', brand: {} })
  const proven = await mktClient(db, { name: 'Delta Secret Clinic' })
  const ct = await assignTreatment(me, fresh.id, lib.treatmentId, TODAY, { tasks: false })
  const ctProven = await assignTreatment(me, proven.id, lib.treatmentId, TODAY, { tasks: false })
  const conceptId = lib.concept['OPP-A01-C01']
  // The other clinic ran this concept and it was evaluated as promising, a week ago.
  const campaign = await one<{ id: string }>(db, `insert into public.mkt_campaigns (client_id, name) values ($1, 'Leads') returning id`, [proven.id])
  await db.query(`insert into public.mkt_ads (client_id, campaign_id, name, concept_id, publication_status, delivery_status) values ($1, $2, 'Ad', $3, 'published', 'delivering')`, [proven.id, campaign.id, conceptId])
  await db.query(`insert into public.mkt_experiments (client_id, client_treatment_id, concept_id, title, category, status, evidence_status, evaluated_at) values ($1, $2, $3, 'Delta test', 'concept', 'completed', 'promising', '2026-11-18T10:00:00Z')`, [proven.id, ctProven.id, conceptId])
  await publishPlaybook(me, lib.playbookId, 'Second version')

  const keys = {
    brand: `brand-incomplete:${fresh.id}`,
    update: `playbook-update:${ct.id}:2`,
    elsewhere: `proven-elsewhere:${ct.id}:${conceptId}`,
    angle: (code: string) => `untested-angle:${ct.id}:${lib.angle[code]}`,
  }
  const mineOnly = async () => (await computeOpportunities(me, NOW)).filter((c) => c.client_id === fresh.id)
  const candidates = await mineOnly()
  const byKey = Object.fromEntries(candidates.map((c) => [c.dedupe_key, c]))

  // Three angles nobody has touched for this client, including the one held for review (it is not "not applicable").
  for (const code of ['OPP-A01', 'OPP-A02', 'OPP-A03']) assert.equal(byKey[keys.angle(code)]?.kind, 'untested_angle', code)
  assert.deepEqual(byKey[keys.angle('OPP-A01')].evidence, { angle: 'OPP-A01', concepts: 2 })
  // The clinic that IS running it gets no "untested angle" for that angle.
  const all = await computeOpportunities(me, NOW)
  assert.ok(!all.some((c) => c.dedupe_key === `untested-angle:${ctProven.id}:${lib.angle['OPP-A01']}`))

  // Proven elsewhere: raised from the other client's evidence STATUS and nothing else of theirs.
  const elsewhere = byKey[keys.elsewhere]
  assert.equal(elsewhere.kind, 'proven_elsewhere')
  assert.deepEqual(elsewhere.evidence, { concept: 'OPP-A01-C01', clients_with_evidence: 1 })
  assert.match(elsewhere.title, /^Gamma Dental: OPP-A01-C01 "The meeting" has promising evidence at 1 other client$/)
  assert.match(elsewhere.reasoning, /not a prediction/)
  const said = JSON.stringify(elsewhere)
  for (const secret of ['Delta', 'Secret', proven.code, proven.id, ctProven.id, campaign.id]) assert.ok(!said.includes(secret), secret)
  // Not raised for the client that has the evidence, nor for a concept nobody has evidence for.
  assert.ok(!all.some((c) => c.dedupe_key === `proven-elsewhere:${ctProven.id}:${conceptId}`))
  assert.ok(!candidates.some((c) => c.kind === 'proven_elsewhere' && c.dedupe_key !== keys.elsewhere))

  assert.equal(byKey[keys.update].kind, 'playbook_update')
  assert.deepEqual(byKey[keys.update].evidence, { from: 1, to: 2 })
  assert.equal(byKey[keys.brand].kind, 'missing_brand')
  assert.deepEqual(byKey[keys.brand].evidence, { missing: ['tone', 'colors', 'logo_note'] })
  assert.ok(!all.some((c) => c.dedupe_key === `brand-incomplete:${proven.id}`))
  // Ordered by score, highest first, and every one says why and where to go.
  assert.deepEqual(all.map((c) => c.score), [...all.map((c) => c.score)].sort((a, b) => b - a))
  for (const c of candidates) assert.ok(c.title && c.reasoning && c.href?.startsWith('/marketing/'), c.dedupe_key)
  // A concept that serves two angles and is delivering is ONE concept running, not two.
  await db.query(`insert into public.mkt_ads (client_id, campaign_id, name, concept_id, publication_status, delivery_status) values ($1, $2, 'Shared', $3, 'published', 'delivering')`, [proven.id, campaign.id, lib.concept['OPP-A01-C02']])
  await db.query(`update public.mkt_clients set monthly_budget = 3000 where id = $1`, [proven.id])
  const fit = (await computeOpportunities(me, NOW)).find((c) => c.dedupe_key === `budget-concepts:${ctProven.id}:low`)!
  assert.deepEqual(fit.evidence, { running: 2, budget: 3000, range: { min: 8, max: 15 } })

  // Stored once.
  const stored = async (key: string) => one<{ id: string; status: string; defer_until: string | null; task_id: string | null; title: string }>(db, `select id, status, defer_until::text, task_id, title from public.mkt_opportunities where dedupe_key = $1`, [key])
  const mineStored = () => count(db, `public.mkt_opportunities where client_id = $1`, [fresh.id])
  const first = await refreshOpportunities(me, NOW)
  assert.ok(first.added >= candidates.length)
  const total = await mineStored()
  assert.equal(total, new Set(candidates.map((c) => c.dedupe_key)).size)
  const second = await refreshOpportunities(me, NOW)
  assert.deepEqual([second.added, second.resolved], [0, 0])
  assert.equal(await mineStored(), total)
  for (const key of [keys.brand, keys.update, keys.elsewhere, keys.angle('OPP-A01')]) assert.equal((await stored(key)).status, 'open', key)

  // The brand profile is completed: that opportunity no longer holds and is resolved, not deleted.
  await db.query(`update public.mkt_clients set brand = '{"tone":"Calm","colors":"Navy","logo_note":"Top left"}' where id = $1`, [fresh.id])
  assert.equal((await refreshOpportunities(me, NOW)).resolved, 1)
  assert.equal((await stored(keys.brand)).status, 'resolved')
  // It becomes true again: the same row is reopened, not a second one raised.
  await db.query(`update public.mkt_clients set brand = '{"tone":"Calm"}' where id = $1`, [fresh.id])
  assert.equal((await refreshOpportunities(me, NOW)).added, 0)
  assert.equal((await stored(keys.brand)).status, 'open')
  assert.equal(await mineStored(), total)

  // Dismissed stays dismissed, however many times the rules still say it holds.
  await db.query(`update public.mkt_opportunities set status = 'dismissed', decided_by = $2 where dedupe_key = $1`, [keys.update, director])
  // Deferred to a future date stays deferred; deferred to a date that has passed comes back.
  await db.query(`update public.mkt_opportunities set status = 'deferred', defer_until = '2026-12-10' where dedupe_key = $1`, [keys.angle('OPP-A02')])
  await db.query(`update public.mkt_opportunities set status = 'deferred', defer_until = '2026-11-25' where dedupe_key = $1`, [keys.angle('OPP-A03')])
  await db.query(`update public.mkt_opportunities set status = 'approved' where dedupe_key = $1`, [keys.angle('OPP-A01')])
  await refreshOpportunities(me, NOW)
  await refreshOpportunities(me, NOW)
  assert.equal((await stored(keys.update)).status, 'dismissed')
  assert.deepEqual([(await stored(keys.angle('OPP-A02'))).status, (await stored(keys.angle('OPP-A02'))).defer_until], ['deferred', '2026-12-10'])
  assert.deepEqual([(await stored(keys.angle('OPP-A03'))).status, (await stored(keys.angle('OPP-A03'))).defer_until], ['open', null])
  assert.equal((await stored(keys.angle('OPP-A01'))).status, 'approved')
  // Read on the day the deferral ends, it reopens.
  await refreshOpportunities(me, '2026-12-10T08:00:00.000Z')
  assert.equal((await stored(keys.angle('OPP-A02'))).status, 'open')
  // A dismissed one that stops holding is still the person's decision, not "resolved".
  await acceptPlaybookUpdate(me, ct.id)
  await refreshOpportunities(me, NOW)
  assert.equal((await stored(keys.update)).status, 'dismissed')
  assert.equal(await mineStored(), total)

  // Converting makes exactly one task, whoever clicks and however often.
  const opportunity = await stored(keys.elsewhere)
  const assignee = await staff(db, 'producer')
  const taskId = await convertOpportunity(me, opportunity.id, assignee, director)
  assert.equal(await convertOpportunity(me, opportunity.id, null, director), taskId)
  assert.equal(await convertOpportunity(as(db, await staff(db, 'strategist')), opportunity.id, null, director), taskId)
  assert.deepEqual(await rows(db, `select id, title, assignee_id, client_id, entity_type, status from public.mkt_tasks where entity_id = $1`, [opportunity.id]),
    [{ id: taskId, title: opportunity.title, assignee_id: assignee, client_id: fresh.id, entity_type: 'opportunity', status: 'todo' }])
  const converted = await one<Record<string, unknown>>(db, `select status, task_id, decided_by from public.mkt_opportunities where id = $1`, [opportunity.id])
  assert.deepEqual(converted, { status: 'converted', task_id: taskId, decided_by: director })
  await refreshOpportunities(me, NOW)
  assert.equal((await stored(keys.elsewhere)).status, 'converted')
  await assert.rejects(convertOpportunity(me, crypto.randomUUID(), null, director))
})

// ---------------------------------------------------- the bridge to the CRM
test('mkt_funnel counts what became of the enquiries created in a window, per campaign and ad, and nothing about who they were', async () => {
  const db = await database()
  const c = await clinic(db, { module: false })
  const other = await clinic(db, { module: false })
  const director = await staff(db, 'director')
  const me = as(db, director)
  const make = async (campaign: string | null, ad: string | null, created: string, statuses: string[] = [], o: { test?: boolean; org?: string } = {}) => {
    const id = await lead(db, o.org ?? c.id, { created_at: created })
    await db.query(`update public.leads set campaign_id = $2, ad_id = $3, is_test = $4 where id = $1`, [id, campaign, ad, !!o.test])
    for (const s of statuses) await db.query(`update public.leads set status = $2 where id = $1`, [id, s])
    return id
  }
  const IN = '2026-11-10T09:00:00Z'
  // Qualified and then lost: it WAS qualified, and it is lost now. Both are true and both are counted.
  await make('cmp_1', 'ad_A', IN, ['contacted', 'qualified', 'lost'])
  // All the way to a treatment, paid in two parts.
  const winner = await make('cmp_1', 'ad_A', IN, ['qualified', 'booked', 'attended'])
  await db.query(`insert into public.sales (organization_id, lead_id, amount_minor, currency) values ($1, $2, 250000, 'EUR'), ($1, $2, 150050, 'EUR')`, [c.id, winner])
  // Arrived and nothing more.
  await make('cmp_1', 'ad_B', IN)
  // No identifiers: it is counted, and it is not assigned to any campaign.
  await make(null, null, IN, ['contacted'])
  // A test lead that went all the way, a lead from before the window, one exactly at its end, another clinic's lead.
  const testLead = await make('cmp_1', 'ad_A', IN, ['qualified', 'booked'], { test: true })
  await db.query(`insert into public.sales (organization_id, lead_id, amount_minor, currency) values ($1, $2, 999900, 'EUR')`, [c.id, testLead])
  await make('cmp_1', 'ad_A', '2026-10-31T23:59:59Z', ['qualified'])
  await make('cmp_1', 'ad_A', '2026-12-01T00:00:00Z', ['qualified'])
  await make('cmp_1', 'ad_A', IN, ['qualified'], { org: other.id })
  // Exactly at the start of the window is inside it.
  await make('cmp_2', null, '2026-11-01T00:00:00Z', ['booked'])

  const { data, error } = await me.rpc('mkt_funnel', { p_org: c.id, p_from: '2026-11-01T00:00:00Z', p_to: '2026-12-01T00:00:00Z' })
  assert.equal(error, null)
  const result = (data as Record<string, unknown>[]).sort((a, b) => `${a.campaign_ref}|${a.ad_ref}`.localeCompare(`${b.campaign_ref}|${b.ad_ref}`))
  assert.deepEqual(result, [
    { campaign_ref: 'cmp_1', ad_ref: 'ad_A', leads: 2, contacted: 2, qualified: 2, booked: 1, attended: 1, won: 1, lost: 1, sales_count: 2, sales_minor: 400050, currency: 'EUR' },
    { campaign_ref: 'cmp_1', ad_ref: 'ad_B', leads: 1, contacted: 0, qualified: 0, booked: 0, attended: 0, won: 0, lost: 0, sales_count: 0, sales_minor: 0, currency: null },
    { campaign_ref: 'cmp_2', ad_ref: null, leads: 1, contacted: 1, qualified: 1, booked: 1, attended: 0, won: 0, lost: 0, sales_count: 0, sales_minor: 0, currency: null },
    { campaign_ref: null, ad_ref: null, leads: 1, contacted: 1, qualified: 0, booked: 0, attended: 0, won: 0, lost: 0, sales_count: 0, sales_minor: 0, currency: null },
  ])

  // The shape of what crosses the bridge: twelve columns of references and counts. No person is in it.
  const columns = Object.keys(result[0]).sort()
  assert.deepEqual(columns, ['ad_ref', 'attended', 'booked', 'campaign_ref', 'contacted', 'currency', 'leads', 'lost', 'qualified', 'sales_count', 'sales_minor', 'won'])
  for (const column of columns) assert.doesNotMatch(column, /name|phone|mail|note|lead_id|^id$|answers|ip|user_agent/)
  const text = JSON.stringify(result)
  const people = await rows<{ id: string; name: string; phone_e164: string; email: string }>(db, `select id, name, phone_e164, email from public.leads where organization_id = $1`, [c.id])
  assert.ok(people.length >= 8)
  for (const p of people) for (const value of [p.id, p.name, p.phone_e164, p.email]) assert.ok(!text.includes(value), 'a lead\'s own detail is in the funnel output')

  // An empty window, and another clinic's window, are their own answers.
  assert.deepEqual((await me.rpc('mkt_funnel', { p_org: c.id, p_from: '2025-01-01T00:00:00Z', p_to: '2025-02-01T00:00:00Z' })).data, [])
  assert.deepEqual((await me.rpc('mkt_funnel', { p_org: other.id, p_from: '2026-11-01T00:00:00Z', p_to: '2026-12-01T00:00:00Z' })).data,
    [{ campaign_ref: 'cmp_1', ad_ref: 'ad_A', leads: 1, contacted: 1, qualified: 1, booked: 0, attended: 0, won: 0, lost: 0, sales_count: 0, sales_minor: 0, currency: null }])
  // Names of organisations, for linking a client to one - and only the five columns that takes.
  const orgs = (await me.rpc('mkt_organizations', {})).data as Record<string, unknown>[]
  assert.ok(orgs.some((o) => o.id === c.id && o.slug === c.slug))
  assert.deepEqual(Object.keys(orgs[0]).sort(), ['currency', 'id', 'name', 'slug', 'status'])
})

// ------------------------------------------------------------------ search
test('search returns kinds and rows across the workspace, to staff only', async () => {
  const db = await database()
  const { lib, me, client, ct } = await world(db, 'SRC', { name: 'Zebrafinch Dental' })
  const brief = await createBrief(me, briefFor(lib, client, ct.id))
  await recordAsset(me, { clientId: client.id, title: 'Reception photo', kind: 'clinic', source: 'upload', storagePath: 's/1.jpg', tags: ['quokkatag', 'reception'] })
  const search = async (q: string, who = me) => {
    const { data, error } = await who.rpc('mkt_search', { q })
    assert.equal(error, null)
    return data as { kind: string; id: string; title: string; subtitle: string; ref: string }[]
  }

  const byName = await search('zebrafinch')
  assert.deepEqual(byName.filter((r) => r.kind === 'client'), [{ kind: 'client', id: client.id, title: 'Zebrafinch Dental', subtitle: client.code, ref: client.code }])
  assert.deepEqual(Object.keys(byName[0]).sort(), ['id', 'kind', 'ref', 'subtitle', 'title'])
  // Case does not matter, and a code finds things as well as a title does.
  assert.ok((await search('ZEBRAFINCH')).some((r) => r.id === client.id))
  const byCode = await search('SRC-A01-C01')
  assert.ok(byCode.some((r) => r.kind === 'concept' && r.id === lib.concept['SRC-A01-C01'] && r.ref === 'SRC-A01-C01'))
  assert.ok((await search(brief.code)).some((r) => r.kind === 'brief' && r.id === brief.id))
  // Bulgarian text in a hook.
  assert.ok((await search('усмивката си на срещи')).some((r) => r.kind === 'hook' && r.ref === 'SRC-A01-C01' && r.subtitle === 'SRC-A01-C01-H01'))
  // Part of a tag finds the asset that carries it.
  const byTag = await search('quokka')
  assert.deepEqual(byTag.map((r) => [r.kind, r.title]), [['asset', 'Reception photo']])
  // A longer query that merely CONTAINS a tag is not a match for it.
  assert.deepEqual(await search('quokkatag-and-more'), [])

  const kinds = new Set(['client', 'treatment', 'angle', 'concept', 'hook', 'knowledge', 'brief', 'asset', 'campaign', 'ad', 'experiment', 'research', 'task', 'report', 'learning'])
  const broad = await search('SRC')
  assert.ok(broad.length > 5 && broad.length <= 80)
  for (const r of broad) assert.ok(kinds.has(r.kind), r.kind)

  // Too short to be a search; and a wildcard is a character to look for, not a way to list everything.
  for (const q of ['', ' ', 'z', '%%', '__', '%_%', ' % ', 'zebra%finch', 'zebr_finch', 'SRC%']) assert.deepEqual(await search(q), [], JSON.stringify(q))
  // Our own names are made of underscores: part of one, underscores and all, finds the brief.
  assert.ok((await search(`${client.code}_SRC_A01`)).some((r) => r.kind === 'brief' && r.id === brief.id))

  // Row level security decides: a clinic's owner and a stranger find nothing, with the same query.
  const c = await clinic(db, { module: false })
  assert.deepEqual(await search('zebrafinch', as(db, c.owner)), [])
  assert.deepEqual(await search('SRC', as(db, await user(db))), [])
  assert.deepEqual(await search('zebrafinch', as(db, await staff(db, 'reviewer'))), byName)
  assert.deepEqual(await search('zebrafinch', as(db, await staff(db, 'director', false))), [])
})

test('deleting a clinic\'s organisation leaves the agency\'s marketing client and its work, unlinked', async () => {
  const db = await database()
  const c = await clinic(db, { module: false })
  const { lib, me, client, ct } = await world(db, 'DEL', { organizationId: c.id })
  const brief = await createBrief(me, briefFor(lib, client, ct.id))
  await lead(db, c.id)

  // The reference is `on delete set null`: it never blocks the deletion and never takes marketing records with it.
  await db.query(`delete from public.organizations where id = $1`, [c.id])
  assert.equal(await count(db, `public.organizations where id = $1`, [c.id]), 0)
  assert.equal(await count(db, `public.leads where organization_id = $1`, [c.id]), 0)
  assert.deepEqual(await one(db, `select organization_id, name from public.mkt_clients where id = $1`, [client.id]), { organization_id: null, name: client.name })
  assert.equal(await count(db, `public.mkt_briefs where id = $1`, [brief.id]), 1)
  assert.equal(await count(db, `public.mkt_client_treatments where id = $1`, [ct.id]), 1)
})
