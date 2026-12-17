import { PGlite } from '@electric-sql/pglite'
import { readFile, readdir } from 'node:fs/promises'
import type { SupabaseClient } from '@supabase/supabase-js'

/** `before`: stop ahead of that migration file (e.g. '0048'), so a test can populate the old schema first. */
export async function commerceDatabase(options: { before?: string } = {}) {
  // TEST_DB_FACTORY names a module whose create() returns a database with the
  // same few methods, backed by a real server: used to run this suite against
  // the PostgreSQL version production runs. Unset, as always: in-memory.
  const db: PGlite = process.env.TEST_DB_FACTORY ? await (await import(process.env.TEST_DB_FACTORY)).create() : new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated, service_role; grant execute on function auth.uid() to authenticated, service_role;`)
  for (const file of (await readdir('supabase/migrations')).filter(f => f.endsWith('.sql') && !f.includes('cron')).sort()) {
    if (options.before && file >= options.before) break
    await db.exec((await readFile(`supabase/migrations/${file}`, 'utf8')).replace('create extension if not exists pgcrypto;', ''))
  }
  return db
}

/** Applies one migration file by name, e.g. after populating the schema that precedes it. */
export async function applyMigration(db: PGlite, file: string) {
  await db.exec((await readFile(`supabase/migrations/${file}`, 'utf8')).replace('create extension if not exists pgcrypto;', ''))
}

/** Test transport only: execute the production Supabase query operations in PostgreSQL.
 * No business rules are reproduced here; migrations, receiver and dispatcher are real.
 */
export function databaseClient(db: PGlite): SupabaseClient {
  const quote = (value: string) => `"${value.replaceAll('"','""')}"`
  class Query {
    table: string; columns = '*'; filters: [string, unknown][] = []; values: Record<string, unknown> | null = null; operation = 'select'; one = false
    constructor(table: string) { this.table = table }
    select(columns = '*') { this.columns = columns; return this }
    eq(key: string,value: unknown) { this.filters.push([key,value]); return this }
    is(key: string,value: null) { this.filters.push([key,value]); return this }
    insert(row: Record<string,unknown>) { this.operation = 'insert'; this.values = row; return this }
    update(row: Record<string,unknown>) { this.operation = 'update'; this.values = row; return this }
    maybeSingle() { this.one = true; return this }
    single() { this.one = true; return this }
    async run() {
      try {
        const args: unknown[] = []
        const bind = (value: unknown) => { args.push(value); return `$${args.length}` }
        let sql: string
        if (this.operation === 'insert') {
          sql = `insert into ${quote(this.table)} (${Object.keys(this.values!).map(quote)}) values (${Object.values(this.values!).map(bind)}) returning *`
        } else {
          sql = this.operation === 'update' ? `update ${quote(this.table)} set ${Object.entries(this.values!).map(([key,value]) => `${quote(key)}=${bind(value)}`).join(',')}` : `select * from ${quote(this.table)}`
          if (this.filters.length) sql += ` where ${this.filters.map(([key,value]) => value === null ? `${quote(key)} is null` : `${quote(key)}=${bind(value)}`).join(' and ')}`
          if (this.operation === 'update') sql += ' returning *'
        }
        const { rows } = await db.query<Record<string,any>>(sql,args)
        if (this.columns.includes('organizations!inner')) for (const row of rows) {
          row.organizations = (await db.query('select status from organizations where id=$1',[row.organization_id])).rows[0]
        }
        return { data: this.one ? rows[0] ?? null : rows, error: null }
      } catch (error: any) { return { data: null, error: { code: error.code, message: error.message } } }
    }
    then(resolve: any, reject: any) { return this.run().then(resolve,reject) }
  }
  return {
    from: (table: string) => new Query(table),
    rpc: async (name: string,args: Record<string,unknown>) => {
      try {
        const values = Object.values(args)
        const { rows } = await db.query(`select * from ${quote(name)}(${Object.keys(args).map((key,i)=>`${quote(key)} := $${i+1}`).join(',')})`,values)
        return { data: rows, error: null }
      } catch (error: any) { return { data: null, error: { code: error.code, message: error.message } } }
    },
  } as unknown as SupabaseClient
}
