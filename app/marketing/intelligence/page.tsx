import Link from 'next/link'
import { ConfidenceTag, EvidenceClassLegend, EvidenceClassTag, humanise } from '@/components/marketing/strategy-tags'
import { BUTTON, BUTTON_PRIMARY, CODE, Empty, Field, INPUT, LINK, Notice, PageHeader, StatusTag, TABLE, TABLE_WRAP, TD, TH, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import { EVIDENCE_CLASSES, KNOWLEDGE_CATEGORIES, type Knowledge, type Treatment } from '@/lib/marketing/types'

export const dynamic = 'force-dynamic'

type Query = { q?: string; category?: string; evidence?: string; status?: string; treatment?: string; error?: string; ok?: string }
const STATUSES = ['draft', 'in_review', 'approved', 'archived']

export default async function Intelligence({ searchParams }: { searchParams: Promise<Query> }) {
  const [{ db, can }, q] = await Promise.all([requireMarketing(), searchParams])

  // The search text goes into a PostgREST filter expression, where commas, brackets and wildcards are syntax.
  const needle = (q.q ?? '').replace(/[,()%*\\"]/g, ' ').trim().slice(0, 80)
  const category = (KNOWLEDGE_CATEGORIES as readonly string[]).includes(q.category ?? '') ? q.category! : ''
  const evidence = (q.evidence ?? '') in EVIDENCE_CLASSES ? q.evidence! : ''
  const status = STATUSES.includes(q.status ?? '') || q.status === 'all' ? q.status! : ''
  const treatment = /^[A-Z0-9]{2,6}$/.test(q.treatment ?? '') ? q.treatment! : ''

  let query = db.from('mkt_knowledge').select('id, code, title, category, evidence_class, confidence, status, version, last_reviewed, treatments').order('category').order('code').limit(500)
  if (needle) query = query.or(`title.ilike.%${needle}%,body.ilike.%${needle}%,code.ilike.%${needle}%`)
  if (category) query = query.eq('category', category)
  if (evidence) query = query.eq('evidence_class', evidence)
  // Archived items stay out of the way unless they are asked for.
  if (status === '') query = query.neq('status', 'archived')
  else if (status !== 'all') query = query.eq('status', status)
  if (treatment) query = query.contains('treatments', [treatment])

  const [items, treatments, total] = await Promise.all([
    list<Pick<Knowledge, 'id' | 'code' | 'title' | 'category' | 'evidence_class' | 'confidence' | 'status' | 'version' | 'last_reviewed' | 'treatments'>>(query, 'knowledge'),
    list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false).order('sort'), 'treatments'),
    db.from('mkt_knowledge').select('id', { count: 'exact', head: true }),
  ])
  const filtered = Boolean(needle || category || evidence || status || treatment)
  const libraryEmpty = !total.error && (total.count ?? 0) === 0

  return (
    <>
      <PageHeader
        title="Marketing intelligence"
        lead="The master knowledge library: what the agency holds to be true about marketing, what kind of claim each item is, and how sure we are. An external expert's opinion is not a platform rule, and an idea of ours is not a finding. Every item says which it is; only approved items are master intelligence."
        actions={can('write') ? <Link href="/marketing/intelligence/new" className={BUTTON_PRIMARY}>New item</Link> : null}
      />
      <Notice error={q.error} ok={q.ok} />
      <EvidenceClassLegend />

      <form method="get" className="grid grid-cols-2 items-end gap-3 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3 md:grid-cols-6">
        <div className="col-span-2"><Field label="Search title, text or code"><input name="q" type="search" defaultValue={needle} className={INPUT} /></Field></div>
        <Field label="Category">
          <select name="category" defaultValue={category} className={INPUT}>
            <option value="">All</option>
            {KNOWLEDGE_CATEGORIES.map((c) => <option key={c} value={c}>{humanise(c)}</option>)}
          </select>
        </Field>
        <Field label="Evidence class">
          <select name="evidence" defaultValue={evidence} className={INPUT}>
            <option value="">All</option>
            {Object.entries(EVIDENCE_CLASSES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </Field>
        <Field label="Status">
          <select name="status" defaultValue={status} className={INPUT}>
            <option value="">All but archived</option>
            {STATUSES.map((s) => <option key={s} value={s}>{humanise(s)}</option>)}
            <option value="all">Everything</option>
          </select>
        </Field>
        <Field label="Treatment">
          <select name="treatment" defaultValue={treatment} className={INPUT}>
            <option value="">Any</option>
            {treatments.map((t) => <option key={t.id} value={t.code}>{t.code} · {t.name}</option>)}
          </select>
        </Field>
        <div className="col-span-2 flex gap-2 md:col-span-6">
          <button type="submit" className={BUTTON}>Apply</button>
          {filtered ? <Link href="/marketing/intelligence" className={`${BUTTON} text-[var(--color-muted)]`}>Clear</Link> : null}
          <span className="self-center text-xs text-[var(--color-muted)]">{items.length} item{items.length === 1 ? '' : 's'}{items.length === 500 ? ' (first 500 shown; narrow the filters)' : ''}</span>
        </div>
      </form>

      {items.length ? (
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>Code</th><th className={TH}>Title</th><th className={TH}>Category</th><th className={TH}>Evidence class</th>
                <th className={TH}>Confidence</th><th className={TH}>Status</th><th className={TH}>Version</th><th className={TH}>Last reviewed</th>
              </tr>
            </thead>
            <tbody>
              {items.map((k) => (
                <tr key={k.id}>
                  <td className={TD}><span className={CODE}>{k.code}</span></td>
                  <td className={`${TD} min-w-56`}>
                    <Link href={`/marketing/intelligence/${k.id}`} className={LINK}>{k.title}</Link>
                    {k.treatments.length ? <span className="ml-2 text-xs text-[var(--color-muted)]">{k.treatments.join(', ')}</span> : null}
                  </td>
                  <td className={`${TD} whitespace-nowrap`}>{humanise(k.category)}</td>
                  <td className={TD}><EvidenceClassTag value={k.evidence_class} /></td>
                  <td className={TD}><ConfidenceTag value={k.confidence} /></td>
                  <td className={TD}><StatusTag status={k.status} /></td>
                  <td className={`${TD} tabular-nums`}>v{k.version}</td>
                  <td className={`${TD} whitespace-nowrap`}>{fmtDate(k.last_reviewed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : libraryEmpty ? (
        <Empty action={<Link href="/marketing/playbooks" className={BUTTON}>Go to treatment playbooks</Link>}>
          The library holds nothing yet. The starting set of principles, rules and frameworks is loaded together with the treatment playbooks: what the agency itself stated as its method arrives approved, everything else as a draft to be reviewed. Or add the first item by hand.
        </Empty>
      ) : (
        <Empty action={<Link href="/marketing/intelligence" className={BUTTON}>Clear the filters</Link>}>No item matches these filters.</Empty>
      )}
    </>
  )
}
