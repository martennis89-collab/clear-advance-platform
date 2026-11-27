import Link from 'next/link'
import { BUTTON, CODE, Empty, INPUT, LINK, Notice, PageHeader, Panel } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { hrefFor } from '@/lib/marketing/links'

export const dynamic = 'force-dynamic'

type Hit = { kind: string; id: string; title: string; subtitle: string | null; ref: string | null }
// The order results are grouped in: where work is, before what it is made from.
const KINDS: [string, string][] = [
  ['client', 'Clients'], ['treatment', 'Treatments'], ['angle', 'Angles'], ['concept', 'Concepts'], ['hook', 'Hooks'], ['knowledge', 'Marketing intelligence'],
  ['brief', 'Briefs'], ['asset', 'Creative assets'], ['campaign', 'Campaigns'], ['ad', 'Ads'], ['experiment', 'Experiments'], ['learning', 'Learnings'],
  ['research', 'Competitor intelligence'], ['task', 'Tasks'], ['report', 'Reports'],
]
const LIMIT = 80

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string; error?: string; ok?: string }> }) {
  const [{ db }, params] = await Promise.all([requireMarketing(), searchParams])
  const q = (params.q ?? '').trim().slice(0, 80)
  let hits: Hit[] = []
  let failed = false
  if (q.length >= 2) {
    // mkt_search runs as the signed-in person, so row level security decides what comes back.
    const { data, error } = await db.rpc('mkt_search', { q })
    if (error) failed = true
    else hits = (data ?? []) as Hit[]
  }
  const known = new Set(KINDS.map(([kind]) => kind))
  const groups = [...KINDS, ...[...new Set(hits.map((h) => h.kind))].filter((k) => !known.has(k)).map((k): [string, string] => [k, k])]
    .map(([kind, label]) => ({ kind, label, rows: hits.filter((h) => h.kind === kind) }))
    .filter((g) => g.rows.length)

  return (
    <>
      <PageHeader title="Search" lead="Across clients, the library, creative work, campaigns, experiments, research, tasks and reports. Matches part of a name, a code or the text." />
      <Notice error={params.error ?? (failed ? 'The search could not be run. Try again.' : undefined)} ok={params.ok} />
      <form method="get" role="search" className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm sm:max-w-xl">
          <span className="text-xs font-medium text-[var(--color-muted)]">Search for</span>
          <input name="q" type="search" defaultValue={q} minLength={2} maxLength={80} required autoFocus={!q} className={INPUT} />
        </label>
        <button type="submit" className={BUTTON}>Search</button>
      </form>

      {q.length < 2 ? (
        <Empty>{q ? 'Type at least two characters.' : 'Type a name, a code such as INV-A01, or a few words.'}</Empty>
      ) : failed ? null : groups.length ? (
        <>
          <p className="text-xs text-[var(--color-muted)]">
            {hits.length} result{hits.length === 1 ? '' : 's'} for &ldquo;{q}&rdquo;{hits.length >= LIMIT ? `. Only the first ${LIMIT} are shown; a longer search text narrows them.` : '.'}
          </p>
          {groups.map((g) => (
            <Panel key={g.kind} title={`${g.label} (${g.rows.length})`}>
              <ul className="flex flex-col gap-1.5">
                {g.rows.map((h) => (
                  <li key={`${h.kind}-${h.id}`} className="flex flex-wrap items-baseline gap-2 text-sm">
                    <Link href={hrefFor(h.kind, h.id, h.ref)} className={`${LINK} min-w-0 break-words`}>{h.title.length > 160 ? `${h.title.slice(0, 160)}…` : h.title}</Link>
                    {h.subtitle ? <span className={CODE}>{h.subtitle.replaceAll('_', ' ')}</span> : null}
                  </li>
                ))}
              </ul>
            </Panel>
          ))}
        </>
      ) : (
        <Empty action={<Link href="/marketing" className={BUTTON}>Back to the Command Centre</Link>}>Nothing matches &ldquo;{q}&rdquo;. Search looks for the text as written, so try a shorter part of the word or the record&apos;s code.</Empty>
      )}
    </>
  )
}
