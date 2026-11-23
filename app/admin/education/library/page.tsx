import Link from 'next/link'
import { OUTLINE, TOPICS, topicLabel } from '@/lib/newsletter/content'
import { listMasters } from '@/lib/newsletter/service'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { loadDraftLibrary, newArticle } from '../actions'

export const dynamic = 'force-dynamic'

const BUTTON = 'rounded border border-[var(--color-line)] px-2 py-1 text-xs'
const TH = 'px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]'
const TD = 'border-t border-[var(--color-line)] px-3 py-2 align-top'

const EDITORIAL: Record<string, string> = { draft: 'Draft', in_review: 'In review', ready: 'Ready for clinics', retired: 'Retired' }

/**
 * The shared library and the year's plan.
 *
 * An article is written once here and copied to each clinic that takes it.
 * Nothing in the library reaches a patient: a clinic's copy can be approved
 * only if a named clinician reviewed the text, and editing the text here puts
 * that review back to "not reviewed".
 */
export default async function LibraryPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams
  const db = await createSupabaseServerClient()
  let masters: Awaited<ReturnType<typeof listMasters>> = []
  let missing = false
  try {
    masters = await listMasters(db)
  } catch {
    missing = true
  }
  const written = new Map(masters.map((m) => [m.number, m]))

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href="/admin/education" className="text-xs text-[var(--color-muted)] underline underline-offset-4">Patient education</Link>
        <h1 className="mt-2 text-lg font-medium tracking-tight">Content library</h1>
        <p className="text-sm text-[var(--color-muted)]">
          Educational articles, written once and adapted by each clinic. Draft until a clinician has reviewed them; nothing here is medical advice to a particular person.
        </p>
      </div>

      {error ? <p role="alert" className="rounded border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">{error}</p> : null}
      {missing ? (
        <p className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">The newsletter tables are not in this database yet. Migration 0036 has to be applied first.</p>
      ) : null}

      {!missing && masters.length < 12 ? (
        <form action={loadDraftLibrary} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
          <p className="text-sm">The twelve starting articles are not all in the library.</p>
          <p className="mt-1 text-xs text-[var(--color-muted)]">Loading them writes each one as a draft that no clinician has reviewed. Articles already there are left as they are.</p>
          <button type="submit" className={`${BUTTON} mt-3`}>Load the twelve drafts</button>
        </form>
      ) : null}

      {!missing ? (
        <form action={newArticle} className="flex flex-wrap items-end gap-3 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-[var(--color-muted)]">
            New article: title
            <input type="text" name="title" required minLength={3} maxLength={200} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1.5 text-sm text-[var(--color-ink)]" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
            Topic
            <select name="topic" className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1.5 text-sm text-[var(--color-ink)]">
              {Object.entries(TOPICS).map(([key, label]) => <option key={key} value={key}>{label.en}</option>)}
            </select>
          </label>
          <button type="submit" className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white">Create and write it</button>
        </form>
      ) : null}

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Articles</h2>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                <th className={TH}>№</th>
                <th className={TH}>Article</th>
                <th className={TH}>Topic</th>
                <th className={TH}>Editorial</th>
                <th className={TH}>Clinical review</th>
                <th className={TH}>Version</th>
              </tr>
            </thead>
            <tbody>
              {masters.map((m) => (
                <tr key={m.id}>
                  <td className={`${TD} tabular-nums`}>{m.number}</td>
                  <td className={TD}><Link href={`/admin/education/library/${m.id}`} className="underline underline-offset-4">{m.title}</Link></td>
                  <td className={TD}>{topicLabel(m.topic, 'en')}</td>
                  <td className={TD}>{EDITORIAL[m.editorial_status] ?? m.editorial_status}</td>
                  <td className={TD}>
                    {m.medical_review_status === 'reviewed' ? <span className="text-emerald-700">Reviewed by {m.reviewed_by_name}</span> : <span className="text-amber-700">Not reviewed</span>}
                  </td>
                  <td className={`${TD} tabular-nums`}>{m.version}</td>
                </tr>
              ))}
              {masters.length === 0 ? <tr><td className={TD} colSpan={6}>The library is empty.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Editorial calendar: 52 weeks of topics</h2>
        <p className="text-xs text-[var(--color-muted)]">
          A plan of subjects, one a week. Only the weeks marked as written have an article; the rest are titles to be written and reviewed. A week is a broadcast to everyone on a clinic&apos;s list that week, not step one of a sequence.
        </p>
        <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                <th className={TH}>Week</th>
                <th className={TH}>Subject</th>
                <th className={TH}>Topic</th>
                <th className={TH}>State</th>
              </tr>
            </thead>
            <tbody>
              {OUTLINE.map((o) => {
                const m = written.get(o.week)
                return (
                  <tr key={o.week}>
                    <td className={`${TD} tabular-nums`}>{o.week}</td>
                    <td className={TD}>{m ? <Link href={`/admin/education/library/${m.id}`} className="underline underline-offset-4">{m.title}</Link> : o.title}</td>
                    <td className={TD}>{topicLabel(o.topic, 'en')}</td>
                    <td className={TD}>{m ? `${EDITORIAL[m.editorial_status]}${m.medical_review_status === 'reviewed' ? ' · reviewed' : ' · not reviewed'}` : <span className="text-[var(--color-muted)]">Not written</span>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
