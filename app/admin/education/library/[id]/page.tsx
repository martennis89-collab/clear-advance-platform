import Link from 'next/link'
import { notFound } from 'next/navigation'
import { TOPICS } from '@/lib/newsletter/content'
import { SAMPLE_VALUES, TAGS, renderIssue } from '@/lib/newsletter/render'
import { type MasterRow } from '@/lib/newsletter/service'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Organization } from '@/lib/types'
import { giveToClinics, saveArticle, setArticleStatus } from '../../actions'

export const dynamic = 'force-dynamic'

const BUTTON = 'rounded border border-[var(--color-line)] px-2 py-1 text-xs'
const PRIMARY = 'rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white'
const INPUT = 'rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1.5 text-sm text-[var(--color-ink)]'
const LABEL = 'flex flex-col gap-1 text-xs text-[var(--color-muted)]'
const PANEL = 'rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5'

/**
 * One article: its text, what a reviewer should check, the record of who
 * reviewed it, and which clinics it is handed to.
 */
export default async function ArticlePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params
  const { error } = await searchParams
  const db = await createSupabaseServerClient()
  const { data } = await db.from('newsletter_master_issues').select('*').eq('id', id).maybeSingle()
  const m = data as MasterRow | null
  if (!m) notFound()

  const [{ data: organizations }, { data: settings }] = await Promise.all([db.from('organizations').select('*').order('name'), db.from('newsletter_settings').select('organization_id, enabled').eq('enabled', true)])
  const enabled = new Set(((settings ?? []) as { organization_id: string }[]).map((s) => s.organization_id))
  const clinics = ((organizations ?? []) as Organization[]).filter((o) => enabled.has(o.id))

  const preview = renderIssue(
    { subject: m.subject, preview: m.preview, intro: m.intro, body: m.body, sources: m.sources ?? [], disclaimer: m.disclaimer, signoff: 'Поздрави,\nЕкипът на {{clinic.name}}' },
    SAMPLE_VALUES,
    { clinicName: SAMPLE_VALUES['clinic.name'], locale: m.locale },
  )
  const notes = (m.sources ?? []).filter((s) => s.internal)

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href="/admin/education/library" className="text-xs text-[var(--color-muted)] underline underline-offset-4">Content library</Link>
        <h1 className="mt-2 text-lg font-medium tracking-tight">№{m.number} · {m.title}</h1>
        <p className="text-sm text-[var(--color-muted)]">
          Version {m.version} · {m.editorial_status === 'ready' ? 'ready for clinics' : m.editorial_status.replace('_', ' ')}
        </p>
      </div>

      {error ? <p role="alert" className="rounded border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">{error}</p> : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <form action={saveArticle} className={`${PANEL} flex flex-col gap-3`}>
          <h2 className="text-sm font-medium">Text</h2>
          <p className="text-xs text-[var(--color-muted)]">
            Saving a change to the text counts a new version. A clinic&apos;s copy takes the new text when you hand the article over again below; that makes the copy unchecked again, and it keeps its send time. A copy that is being sent or was sent keeps the text it has.
          </p>
          <input type="hidden" name="id" value={m.id} />
          <label className={LABEL}>Title<input type="text" name="title" required maxLength={200} defaultValue={m.title} className={INPUT} /></label>
          <label className={LABEL}>E-mail subject (no treatment or condition named beside a person&apos;s name)<input type="text" name="subject" required maxLength={150} defaultValue={m.subject} className={INPUT} /></label>
          <label className={LABEL}>Inbox preview text<input type="text" name="preview" maxLength={200} defaultValue={m.preview} className={INPUT} /></label>
          <label className={LABEL}>
            Topic
            <select name="topic" defaultValue={m.topic} className={INPUT}>
              {Object.entries(TOPICS).map(([key, label]) => <option key={key} value={key}>{label.en}</option>)}
            </select>
          </label>
          <label className={LABEL}>
            Article. A blank line starts a paragraph, &quot;## &quot; a heading, &quot;- &quot; a list item, **bold**. No HTML and no typed web addresses.
            <textarea name="body" rows={22} required maxLength={12000} defaultValue={m.body} className={`${INPUT} font-mono text-xs`} />
          </label>
          <label className={LABEL}>Educational disclaimer<textarea name="disclaimer" rows={3} maxLength={600} defaultValue={m.disclaimer} className={INPUT} /></label>
          <p className="text-xs text-[var(--color-muted)]">Tags: {TAGS.filter((t) => t.key !== 'unsubscribe.url').map((t) => `{{${t.key}}}`).join(' · ')}</p>
          <button type="submit" className={`${PRIMARY} w-fit`}>Save the text</button>
        </form>

        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Preview, with example values</h2>
          <iframe title="Article preview" sandbox="" srcDoc={preview.html} className="h-[44rem] w-full rounded border border-[var(--color-line)] bg-white" />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className={PANEL}>
          <h2 className="text-sm font-medium">Statements worth checking before it goes out</h2>
          {notes.length ? (
            <ul className="mt-2 list-disc pl-5 text-sm">
              {notes.map((n, i) => <li key={i}>{n.note}</li>)}
            </ul>
          ) : <p className="mt-2 text-sm text-[var(--color-muted)]">No notes.</p>}
          <p className="mt-3 text-xs text-[var(--color-muted)]">These notes never appear in an e-mail. No source is cited in the article because none has been checked.</p>
        </div>

        <div className={PANEL}>
          <h2 className="text-sm font-medium">Editorial status</h2>
          <p className="mt-2 text-sm text-[var(--color-muted)]">
            &quot;Ready&quot; is Clear Advance&apos;s own decision that the text is finished. No reviewer is named. What checks an issue is each clinic, and Clear Advance, approving or disapproving the clinic&apos;s copy - and an issue nobody has checked by its send time is approved automatically.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {(['ready', 'draft', 'in_review', 'retired'] as const).filter((s) => s !== m.editorial_status).map((status) => (
              <form key={status} action={setArticleStatus}>
                <input type="hidden" name="id" value={m.id} />
                <input type="hidden" name="status" value={status} />
                <button type="submit" className={status === 'ready' ? PRIMARY : BUTTON}>
                  {status === 'ready' ? 'Mark ready for clinics' : status === 'draft' ? 'Back to draft' : status === 'in_review' ? 'Mark in review' : 'Retire'}
                </button>
              </form>
            ))}
          </div>
        </div>
      </div>

      <div className={PANEL}>
        <h2 className="text-sm font-medium">Hand to clinics</h2>
        <p className="mt-1 text-sm text-[var(--color-muted)]">
          A clinic gets its own copy as a draft, adds its introduction and sign-off, and approves it. Handing over an unreviewed article lets a clinic read it, but the database refuses its approval until a review is recorded and the copy is brought up to date from here.
        </p>
        <form action={giveToClinics} className="mt-3 flex flex-wrap items-end gap-2">
          <input type="hidden" name="id" value={m.id} />
          <label className={LABEL}>
            Clinic
            <select name="organization_id" defaultValue="" required className={INPUT}>
              <option value="" disabled>Choose…</option>
              {clinics.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              {clinics.length > 1 ? <option value="all">Every clinic with the module on</option> : null}
            </select>
          </label>
          <button type="submit" className={PRIMARY}>Hand over / bring up to date</button>
        </form>
        <p className="mt-2 text-xs text-[var(--color-muted)]">
          A new copy is given the clinic&apos;s next free weekly slot at once and starts unchecked. If nobody at the clinic or at Clear Advance approves or disapproves it by then, it is approved automatically at that time and sent - provided sending is switched on for that clinic.
        </p>
        {clinics.length === 0 ? <p className="mt-2 text-xs text-[var(--color-muted)]">No clinic has the module switched on.</p> : null}
      </div>
    </section>
  )
}
