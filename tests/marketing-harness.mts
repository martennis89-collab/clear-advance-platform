import type { SupabaseClient } from '@supabase/supabase-js'
import { seedLibrary, type SeedContent } from '../lib/marketing/service.ts'
import { database, followupClient, user } from './followup-harness.mts'

/**
 * The Marketing OS on the real migrations, with synthetic staff and clients.
 * Nothing here is a business rule: the services under test are the production
 * ones, and this only gives them people to act as and a small library to
 * stand on.
 *
 * Tests in one file share a database, and the master library is global to it.
 * Each test therefore seeds its OWN treatment (`library(db, 'INV')`), so that a
 * test which edits or publishes a playbook cannot change what another one sees.
 */

export type Database = Awaited<ReturnType<typeof database>>
export type MktRoleName = 'director' | 'strategist' | 'producer' | 'analyst' | 'assistant' | 'reviewer' | 'owner'

/** A member of marketing staff who is NOT a platform admin, so that the role alone decides what they may do. */
export async function staff(db: Database, role: MktRoleName, active = true): Promise<string> {
  const id = await user(db)
  await db.query(`insert into public.mkt_staff (user_id, role, active) values ($1, $2, $3)`, [id, role, active])
  return id
}

export const as = (db: Database, userId?: string): SupabaseClient => followupClient(db, userId)

/**
 * A small library for one treatment: three angles (one needs verified
 * financing), four concepts and a few hooks. Short codes repeat across angles
 * on purpose (A01-C01 and A02-C01), as they do in the real library.
 */
export function seedContent(code: string): SeedContent {
  return {
    playbooks: [{
      treatment: { code, name: `Treatment ${code}`, name_bg: `Лечение ${code}` },
      title: `${code} playbook`,
      maturity: 'starter',
      sections: { overview: 'Who it is for and why.', restrictions: 'No guarantees.' },
      items: [
        { kind: 'persona', code: 'P1', title: 'Busy professional', body: 'Works in an office, meets clients.' },
        { kind: 'motivation', code: 'M1', title: 'Confidence at work' },
        { kind: 'objection', code: 'O1', title: 'It will be visible', body: 'Worried colleagues will notice.' },
      ],
      angles: [
        {
          code: `${code}-A01`, title: 'Confidence at work', motivation: 'To smile freely in meetings', description: 'Professional confidence.',
          awareness: [2, 3], reviewed: true,
          concepts: [
            {
              code: `${code}-A01-C01`, title: 'The meeting', idea: 'A professional who stops hiding a smile in meetings.', visual: 'Office, natural light, candid.',
              formats: ['static_4x5', 'video_9x16'], primary_text: 'Усмихвайте се спокойно на всяка среща.', headline: 'Увереност на работа', cta: 'Запазете консултация',
              restrictions: 'No before/after claims.', hypothesis: 'Professional confidence qualifies better than aesthetics.', personas: ['P1'], motivations: ['M1'],
              hooks: [{ text: 'Криете ли усмивката си на срещи?' }, { text: 'Една среща, една усмивка.' }],
            },
            {
              code: `${code}-A01-C02`, title: 'The presentation', idea: 'Presenting without thinking about teeth.', visual: 'Stage, warm light.',
              formats: ['static_4x5'], headline: 'Говорете свободно', also_angles: [`${code}-A03`],
              hooks: [{ text: 'Презентация без притеснение.' }],
            },
          ],
        },
        {
          code: `${code}-A02`, title: 'Affordable monthly', motivation: 'To spread the cost', description: 'Financing makes it reachable.',
          awareness: [4, 5], requires: ['financing'],
          concepts: [
            {
              code: `${code}-A02-C01`, title: 'Per month', idea: 'The cost seen as a monthly amount.', visual: 'Simple typography.',
              formats: ['static_1x1'], headline: 'На месечни вноски', hooks: [{ text: 'Колко струва на месец?' }],
            },
          ],
        },
        {
          code: `${code}-A03`, title: 'Fast start', motivation: 'To begin soon', description: 'A short path to starting.',
          awareness: [5],
          concepts: [
            { code: `${code}-A03-C01`, title: 'This month', idea: 'Start within the month.', visual: 'Calendar.', formats: ['static_4x5'], hooks: [] },
          ],
        },
      ],
    }],
    knowledge: [
      { code: `K-${code}-1`, title: `Method note ${code}`, body: 'One idea per creative.', category: 'principle', evidence_class: 'operating_rule', approved: true },
      { code: `K-${code}-2`, title: `Hypothesis ${code}`, body: 'Doctor-led video may qualify better.', category: 'framework', evidence_class: 'internal_hypothesis' },
    ],
    prompts: [{ code: `prompt_${code.toLowerCase()}`, title: `Prompt ${code}`, purpose: 'Test prompt', body: 'Make it calm.' }],
  }
}

export interface Library {
  code: string
  treatmentId: string
  playbookId: string
  /** By full code: 'INV-A01', 'INV-A01-C01'. */
  angle: Record<string, string>
  concept: Record<string, string>
  /** By concept code and short code: 'INV-A01-C01/H01'. */
  hook: Record<string, string>
}

/** Seed one treatment's library as a platform admin and return the ids tests need. */
export async function library(db: Database, code: string, admin?: string): Promise<Library> {
  const actor = admin ?? (await user(db, true))
  await seedLibrary(as(db, actor), seedContent(code))
  const one = async <T,>(sql: string, args: unknown[]) => (await db.query<T>(sql, args)).rows
  const [treatment] = await one<{ id: string }>(`select id from public.mkt_treatments where code = $1`, [code])
  const [playbook] = await one<{ id: string }>(`select id from public.mkt_playbooks where treatment_id = $1`, [treatment.id])
  const angles = await one<{ id: string; code: string }>(`select id, code from public.mkt_angles where playbook_id = $1`, [playbook.id])
  const concepts = await one<{ id: string; code: string }>(`select id, code from public.mkt_concepts where playbook_id = $1`, [playbook.id])
  const hooks = await one<{ id: string; code: string; short_code: string }>(
    `select h.id, c.code, h.short_code from public.mkt_hooks h join public.mkt_concepts c on c.id = h.concept_id where c.playbook_id = $1`, [playbook.id])
  return {
    code, treatmentId: treatment.id, playbookId: playbook.id,
    angle: Object.fromEntries(angles.map((a) => [a.code, a.id])),
    concept: Object.fromEntries(concepts.map((c) => [c.code, c.id])),
    hook: Object.fromEntries(hooks.map((h) => [`${h.code}/${h.short_code}`, h.id])),
  }
}

let clients = 0
export interface MktClient { id: string; code: string; name: string }

/** A marketing client, written directly: the screens that create one are not under test here. */
export async function mktClient(db: Database, o: { organizationId?: string | null; verifiedFacts?: string[]; brand?: Record<string, string>; name?: string; budget?: number | null; status?: string } = {}): Promise<MktClient> {
  const n = ++clients
  const code = `T${String(n).padStart(3, '0')}${crypto.randomUUID().slice(0, 3).toUpperCase().replace(/[^A-Z0-9]/g, 'X')}`
  const name = o.name ?? `Test Clinic ${n}`
  const { rows } = await db.query<{ id: string }>(
    `insert into public.mkt_clients (organization_id, code, name, verified_facts, brand, monthly_budget, status)
     values ($1, $2, $3, $4::text[], $5::jsonb, $6, $7) returning id`,
    [o.organizationId ?? null, code, name, o.verifiedFacts ?? [], JSON.stringify(o.brand ?? { tone: 'Calm, precise', colors: 'Navy and white', logo_note: 'Top left' }), o.budget ?? null, o.status ?? 'active'],
  )
  return { id: rows[0].id, code, name }
}

/** Every mkt_ table that exists, read from the catalogue so that a table added later is covered without anyone remembering to list it. */
export async function mktTables(db: Database): Promise<string[]> {
  const { rows } = await db.query<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public' and tablename like 'mkt\\_%' order by tablename`)
  return rows.map((r) => r.tablename)
}

export const PERSONAL = ['mkt_notifications', 'mkt_saved_views', 'mkt_ai_messages']
export const APPEND_ONLY = ['mkt_activity', 'mkt_versions', 'mkt_ai_usage']
export const CONFIG = ['mkt_settings', 'mkt_prompts', 'mkt_automations']

/** Run a statement AS a signed-in user (or as the service role), the way the application's own client would, and say whether the database refused it. */
export async function sqlAs<T = Record<string, unknown>>(db: Database, userId: string | null, sql: string, args: unknown[] = [], role?: 'anon'): Promise<{ rows: T[]; error: { code?: string; message?: string } | null }> {
  try {
    const result = await db.transaction(async (tx) => {
      await tx.exec(`set local role ${role ?? (userId ? 'authenticated' : 'service_role')}`)
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId ?? ''])
      return tx.query<T>(sql, args)
    })
    return { rows: result.rows, error: null }
  } catch (error) {
    const e = error as { code?: string; message?: string }
    return { rows: [], error: { code: e.code, message: e.message } }
  }
}
