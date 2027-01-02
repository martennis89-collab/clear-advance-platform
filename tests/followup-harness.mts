import type { PGlite } from '@electric-sql/pglite'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { EmailProvider, OutMessage } from '../lib/followups/provider.ts'
import { provisionClinic, publishTemplate, setSequenceStatus } from '../lib/followups/library.ts'
import { commerceDatabase } from './commerce-test-db.mts'

/**
 * The follow-up module on the real migrations, with a fake mail provider and
 * synthetic people. Nothing in this file is a business rule: the services under
 * test are the production ones, and this only gives them a database to talk to.
 */

type Database = Awaited<ReturnType<typeof commerceDatabase>>

/** A moment outside quiet hours: Monday 23 November 2026, 12:00 in Sofia. */
export const NOW = '2026-11-23T10:00:00.000Z'
export const at = (days: number, from: string = NOW): string => new Date(Date.parse(from) + days * 86_400_000).toISOString()

/**
 * Test transport only: the Supabase query builder calls the follow-up services
 * make, executed in PostgreSQL. Unlike commerce-test-db's client this one can
 * act AS someone: with `userId`, every statement runs as the `authenticated`
 * role with that user's id in the JWT claim, so row level security and grants
 * decide what it sees - the same thing that decides it in production. Without,
 * it runs as `service_role`, as the worker does.
 */
export function followupClient(db: PGlite, userId?: string): SupabaseClient {
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
  const run = async (sql: string, args: unknown[]) => {
    try {
      const result = await db.transaction(async (tx) => {
        await tx.exec(`set local role ${userId ? 'authenticated' : 'service_role'}`)
        await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId ?? ''])
        // Dates stay 'YYYY-MM-DD' as PostgREST returns them.
        return tx.query<Record<string, unknown>>(sql, args, { parsers: { 1082: (value: string) => value } })
      })
      // PostgREST returns timestamps as ISO strings, not Date objects.
      const rows = result.rows.map((row) =>
        Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value])),
      )
      return { rows, error: null }
    } catch (error) {
      const e = error as { code?: string; message?: string }
      return { rows: [] as Record<string, unknown>[], error: { code: e.code, message: e.message } }
    }
  }

  // A text[] or smallint[] column takes a PostgreSQL array, where a jsonb column takes the JSON text `bind` makes. Which columns are arrays is read from the catalogue once per table.
  const arrayColumns = new Map<string, Promise<Set<string>>>()
  const arraysOf = (table: string) => {
    if (!arrayColumns.has(table)) {
      arrayColumns.set(table, db.query<{ column_name: string }>(
        `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 and data_type = 'ARRAY'`, [table],
      ).then((r) => new Set(r.rows.map((x) => x.column_name))))
    }
    return arrayColumns.get(table)!
  }
  const arrayLiteral = (values: unknown[]) => `{${values.map((v) => (v === null ? 'NULL' : `"${String(v).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`)).join(',')}}`

  class Query {
    private filters: string[] = []
    private args: unknown[] = []
    private lists: { index: number; column: string; value: unknown[] }[] = []
    private operation: 'select' | 'insert' | 'update' | 'delete' = 'select'
    private values: Record<string, unknown>[] = []
    private returning = false
    private one = false
    private tail = ''
    constructor(private table: string) {}
    private bind(value: unknown, column?: string) {
      if (column && Array.isArray(value)) this.lists.push({ index: this.args.length, column, value })
      this.args.push(value !== null && typeof value === 'object' && !(value instanceof Date) ? JSON.stringify(value) : value)
      return `$${this.args.length}`
    }
    select() { if (this.operation !== 'select') this.returning = true; return this }
    insert(row: Record<string, unknown> | Record<string, unknown>[]) { this.operation = 'insert'; this.values = Array.isArray(row) ? row : [row]; return this }
    update(row: Record<string, unknown>) { this.operation = 'update'; this.values = [row]; return this }
    eq(key: string, value: unknown) { this.filters.push(`${quote(key)} = ${this.bind(value)}`); return this }
    delete() { this.operation = 'delete'; return this }
    lte(key: string, value: unknown) { this.filters.push(`${quote(key)} <= ${this.bind(value)}`); return this }
    gte(key: string, value: unknown) { this.filters.push(`${quote(key)} >= ${this.bind(value)}`); return this }
    not(key: string, _op: 'is', value: null) { void value; this.filters.push(`${quote(key)} is not null`); return this }
    lt(key: string, value: unknown) { this.filters.push(`${quote(key)} < ${this.bind(value)}`); return this }
    is(key: string, value: null) { void value; this.filters.push(`${quote(key)} is null`); return this }
    in(key: string, values: unknown[]) { this.filters.push(values.length ? `${quote(key)} in (${values.map((v) => this.bind(v)).join(',')})` : 'false'); return this }
    order(key: string, o: { ascending?: boolean } = {}) { this.tail += `${this.tail.includes('order by') ? ',' : ' order by'} ${quote(key)} ${o.ascending === false ? 'desc' : 'asc'}`; return this }
    limit(n: number) { this.tail += ` limit ${Math.trunc(n)}`; return this }
    // PostgREST's inclusive row range, as lib/marketing/funnel.ts pages through delivery rows.
    range(from: number, to: number) { this.tail += ` limit ${Math.trunc(to) - Math.trunc(from) + 1} offset ${Math.trunc(from)}`; return this }
    maybeSingle() { this.one = true; return this }
    single() { this.one = true; return this }
    async execute() {
      let sql: string
      if (this.operation === 'insert') {
        const columns = Object.keys(this.values[0])
        const tuples = this.values.map((row) => `(${columns.map((c) => this.bind(row[c], c)).join(',')})`)
        sql = `insert into public.${quote(this.table)} (${columns.map(quote).join(',')}) values ${tuples.join(',')}${this.returning ? ' returning *' : ''}`
      } else {
        // SET placeholders are bound after the filters were; numbering does not care about order.
        const set = this.operation === 'update' ? Object.entries(this.values[0]).map(([k, v]) => `${quote(k)} = ${this.bind(v, k)}`).join(', ') : ''
        const where = this.filters.length ? ` where ${this.filters.join(' and ')}` : ''
        sql = this.operation === 'delete'
          ? `delete from public.${quote(this.table)}${where}${this.returning ? ' returning *' : ''}`
          : this.operation === 'update'
          ? `update public.${quote(this.table)} set ${set}${where}${this.returning ? ' returning *' : ''}`
          : `select * from public.${quote(this.table)}${where}${this.tail}`
      }
      if (this.lists.length) {
        const arrays = await arraysOf(this.table)
        for (const l of this.lists) if (arrays.has(l.column)) this.args[l.index] = arrayLiteral(l.value)
      }
      const { rows, error } = await run(sql, this.args)
      if (error) return { data: null, error }
      if (this.operation !== 'select' && !this.returning) return { data: null, error: null }
      return { data: this.one ? rows[0] ?? null : rows, error: null }
    }
    then<A, B>(resolve: (value: Awaited<ReturnType<Query['execute']>>) => A, reject?: (reason: unknown) => B) { return this.execute().then(resolve, reject) }
  }

  return {
    from: (table: string) => new Query(table),
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      const keys = Object.keys(args)
      const { rows, error } = await run(`select * from public.${quote(name)}(${keys.map((k, i) => `${quote(k)} := $${i + 1}`).join(',')})`, Object.values(args))
      return error ? { data: null, error } : { data: rows, error: null }
    },
  } as unknown as SupabaseClient
}

/**
 * Stands where Resend would. Delivers nothing. Like the real provider it is
 * idempotent: the same key returns the same id and counts as one send. Tests
 * make it fail to prove that a retry never produces a second message.
 */
export class FakeProvider implements EmailProvider {
  id = 'fake'
  sent = new Map<string, { provider_id: string; message: OutMessage }>()
  calls = 0
  failNext = 0
  async send(message: OutMessage, key: string) {
    this.calls++
    const had = this.sent.get(key)
    if (had) return { provider_id: had.provider_id }
    if (this.failNext > 0) {
      this.failNext--
      throw new Error('the provider did not answer in time')
    }
    const provider_id = `fake_${this.sent.size + 1}_${key.slice(0, 8)}`
    this.sent.set(key, { provider_id, message })
    return { provider_id }
  }
}

let shared: Database | null = null
let counter = 0

/** One database per test file: each test makes its own clinics, which is the isolation the product itself relies on. */
export async function database(): Promise<Database> {
  shared ??= await commerceDatabase()
  return shared
}

export interface Clinic {
  id: string
  slug: string
  owner: string
  /** role `member`: may record outcomes, may not publish or switch anything on. */
  reception: string
  viewer: string
}

export async function user(db: Database, admin = false): Promise<string> {
  const id = crypto.randomUUID()
  await db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${id.slice(0, 8)}@staff.example.test`])
  if (admin) await db.query(`update public.profiles set is_platform_admin = true where id = $1`, [id])
  return id
}

/**
 * A clinic with staff. `module` switches the follow-up module on; `sending`
 * additionally sets everything a real send needs on the clinic's side (sender,
 * the per-clinic switch, all three purposes approved). The global switches are
 * the test's to set.
 */
export async function clinic(db: Database, o: { module?: boolean; sending?: boolean } = { module: true, sending: true }): Promise<Clinic> {
  const slug = `clinic-${++counter}-${crypto.randomUUID().slice(0, 6)}`
  const { rows } = await db.query<{ id: string }>(
    `insert into public.organizations (name, slug, industry, currency, timezone, locale, default_phone_country, client_type, patient_email_from, patient_email_reply_to)
     values ($1, $2, 'dental', 'EUR', 'Europe/Sofia', 'bg', 'BG', 'lead_generation', $3, $4) returning id`,
    [`Клиника ${counter}`, slug, o.sending ? `Клиника <hello@${slug}.example.test>` : null, o.sending ? `office@${slug}.example.test` : null],
  )
  const id = rows[0].id
  const member = async (role: string) => {
    const uid = await user(db)
    await db.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [id, uid, role])
    return uid
  }
  const made: Clinic = { id, slug, owner: await member('owner'), reception: await member('member'), viewer: await member('viewer') }
  if (o.module) {
    await db.query(
      `insert into public.followup_settings (organization_id, enabled, enabled_at, sending_enabled, purposes_approved, brand, links)
       values ($1, true, '2026-01-01T00:00:00Z', $2, $3, $4, $5)`,
      [
        id,
        !!o.sending,
        JSON.stringify(o.sending ? { service: true, follow_up: true, marketing: true } : {}),
        JSON.stringify({ phone: '+359 2 000 0000', address: 'София, ул. Примерна 1' }),
        JSON.stringify({ website: 'https://clinic.example.test', finance: 'https://clinic.example.test/payment' }),
      ],
    )
  }
  return made
}

let people = 0
/** A synthetic enquiry, written the way ingestion writes one. */
export async function lead(db: Database, org: string, o: { email?: string | null; name?: string; consent_privacy?: boolean; created_at?: string } = {}): Promise<string> {
  const n = ++people
  const { rows } = await db.query<{ id: string }>(
    `insert into public.leads (organization_id, name, phone_e164, email, consent_privacy, consent_marketing, created_at)
     values ($1, $2, $3, $4, $5, false, coalesce($6::timestamptz, now())) returning id`,
    [org, o.name ?? `Мария Тестова${n}`, `+3598880${String(10000 + n)}`, o.email === undefined ? `patient${n}@example.test` : o.email, o.consent_privacy ?? true, o.created_at ?? null],
  )
  return rows[0].id
}

/** Book a consultation the way the lead page does: the trigger moves the lead to Booked. */
export async function book(db: Database, org: string, leadId: string, when: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.appointments (organization_id, lead_id, scheduled_at) values ($1, $2, $3) returning id`,
    [org, leadId, when],
  )
  return rows[0].id
}

export async function appointmentStatus(db: Database, appointmentId: string, status: 'attended' | 'no_show' | 'cancelled'): Promise<void> {
  await db.query(`update public.appointments set status = $2 where id = $1`, [appointmentId, status])
}

/** Booked and attended: the point at which the clinic starts recording what came of it. */
export async function attended(db: Database, org: string, leadId: string, when: string = at(-1)): Promise<string> {
  const id = await book(db, org, leadId, when)
  await appointmentStatus(db, id, 'attended')
  return id
}

export async function setGlobalPause(db: Database, paused: boolean): Promise<void> {
  await db.query(`update public.followup_global set sending_paused = $1`, [paused])
}

/** Give a clinic its library, publish every template and switch the named sequences on, as its owner would. */
export async function goLive(db: Database, c: Clinic, sequences: string[]): Promise<void> {
  const owner = followupClient(db, c.owner)
  await provisionClinic(owner, c.id)
  const { rows: templates } = await db.query<{ id: string }>(`select id from public.followup_templates where organization_id = $1`, [c.id])
  for (const t of templates) await publishTemplate(owner, c.id, t.id, { userId: c.owner, source: 'staff' }, NOW)
  for (const key of sequences) {
    const { rows } = await db.query<{ id: string }>(`select id from public.followup_sequences where organization_id = $1 and key = $2`, [c.id, key])
    await setSequenceStatus(owner, c.id, rows[0].id, 'live', { userId: c.owner, source: 'staff' }, NOW)
  }
}

export async function rows<T = Record<string, unknown>>(db: Database, sql: string, args: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, args)).rows
}
