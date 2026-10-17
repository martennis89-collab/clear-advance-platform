import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { commerceDatabase } from './commerce-test-db.mts'

/**
 * Production once held 0029's columns without 0029 being recorded as applied
 * (someone ran the SQL by hand), so `supabase db push` died on its first
 * statement and stopped every migration behind it - including the one that had
 * nothing to do with it.
 *
 * A migration that adds a column cannot assume the column is absent. This
 * re-applies 0029 to a database that already has everything it adds, which is
 * exactly the state that broke the push, and requires it to be a no-op.
 */
test('0029 can be applied again to a database that already has its columns', async () => {
  const db = await commerceDatabase() // runs every migration once, 0029 included
  try {
    const sql = await readFile('supabase/migrations/0029_clinic_booking_alert.sql', 'utf8')
    await db.exec(sql)

    const { rows } = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public'
          and ((table_name = 'organizations' and column_name = 'booking_alert_email')
            or (table_name = 'leads' and column_name in ('booking_note', 'clinic_alerted_at')))
        order by column_name`,
    )
    assert.deepEqual(rows.map((r) => r.column_name), ['booking_alert_email', 'booking_note', 'clinic_alerted_at'])
  } finally {
    await db.close()
  }
})

test('0029 also completes when only some of its columns were applied by hand', async () => {
  const db = await commerceDatabase()
  try {
    // The partial states a hand-applied migration can leave behind.
    await db.exec(`alter table public.leads drop column booking_note, drop column clinic_alerted_at`)
    const sql = await readFile('supabase/migrations/0029_clinic_booking_alert.sql', 'utf8')
    await db.exec(sql)

    const { rows } = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'leads'
          and column_name in ('booking_note', 'clinic_alerted_at') order by column_name`,
    )
    assert.deepEqual(rows.map((r) => r.column_name), ['booking_note', 'clinic_alerted_at'])
  } finally {
    await db.close()
  }
})
