import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ConfidenceTag, EvidenceClassTag, humanise } from '@/components/marketing/strategy-tags'
import {
  BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Fact, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH,
  Tag, fmtDate, fmtWhen,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list, must } from '@/lib/marketing/service'
import { EVIDENCE_CLASSES, type EvidenceClass, type Knowledge } from '@/lib/marketing/types'
import { PROVENANCE } from '@/lib/marketing/taxonomy'
import { approveKnowledge, archiveKnowledge, commentOnKnowledge, restoreKnowledge, returnKnowledgeToDraft, saveKnowledge, sendKnowledgeForReview } from '../actions'
import { KnowledgeFields } from '../form'
import { staffNames } from '../people'

export const dynamic = 'force-dynamic'

const SOURCE_CHECK: Record<string, string> = {
  'source:read': 'The source page was opened and this item was written from it. Not yet checked by a person.',
  'source:supplied': 'The source and what it says were supplied; the page was not opened for this library.',
  'source:search_only': 'Found by search with a summary; the page was not opened.',
}

const FIELD_LABELS: [string, string][] = [
  ['title', 'Title'], ['body', 'Body'], ['category', 'Category'], ['evidence_class', 'Evidence class'], ['confidence', 'Confidence'], ['tags', 'Tags'],
  ['source', 'Source'], ['source_url', 'Source link'], ['treatments', 'Treatments'], ['markets', 'Markets'], ['related', 'Related items'],
]
type Snapshot = { fields?: Record<string, unknown>; previous?: Record<string, unknown> | null }
type VersionRow = { version: number; snapshot: Snapshot; note: string | null; created_by: string | null; created_at: string }
type CommentRow = { id: string; body: string; author_id: string | null; created_at: string }

const show = (key: string, value: unknown): string => {
  if (Array.isArray(value)) return value.join(', ')
  if (value == null || value === '') return ''
  if (key === 'evidence_class') return EVIDENCE_CLASSES[value as EvidenceClass] ?? String(value)
  if (key === 'category' || key === 'confidence') return humanise(String(value))
  return String(value)
}

export default async function KnowledgeItem({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ compare?: string; error?: string; ok?: string }> }) {
  const [{ db, can, session }, { id }, q] = await Promise.all([requireMarketing(), params, searchParams])
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const item = (await must(db.from('mkt_knowledge').select('*').eq('id', id).maybeSingle(), 'knowledge')) as unknown as Knowledge | null
  if (!item) notFound()

  const [versions, comments, related, referencedBy] = await Promise.all([
    list<VersionRow>(db.from('mkt_versions').select('version, snapshot, note, created_by, created_at').eq('entity_type', 'knowledge').eq('entity_id', id).order('version', { ascending: false }), 'versions'),
    list<CommentRow>(db.from('mkt_comments').select('id, body, author_id, created_at').eq('entity_type', 'knowledge').eq('entity_id', id).order('created_at'), 'comments'),
    item.related.length ? list<{ id: string; code: string; title: string; status: string }>(db.from('mkt_knowledge').select('id, code, title, status').in('code', item.related), 'related') : Promise.resolve([]),
    list<{ id: string; code: string; title: string }>(db.from('mkt_knowledge').select('id, code, title').contains('related', [item.code]).neq('id', id), 'referenced by'),
  ])
  const name = await staffNames(db, [item.author, item.approved_by, ...versions.map((v) => v.created_by), ...comments.map((c) => c.author_id)])

  // What the item said at each version. A version with no row of its own is what the next one recorded as "previous".
  const byVersion = new Map(versions.map((v) => [v.version, v]))
  const fieldsAt = (v: number): Record<string, unknown> | null => byVersion.get(v)?.snapshot.fields ?? byVersion.get(v + 1)?.snapshot.previous ?? null
  const history = Array.from({ length: item.version }, (_, i) => item.version - i)
  const current = item as unknown as Record<string, unknown>

  const compare = Number(q.compare)
  const compared = Number.isInteger(compare) && compare >= 1 && compare < item.version ? fieldsAt(compare) : null
  const base = `/marketing/intelligence/${id}`
  const archived = item.status === 'archived'
  // Tags of the form angle:inv-a07 name the playbook angles an item bears on.
  const angleTags = item.tags.filter((t) => /^angle:[a-z0-9]{2,6}-a\d{2}$/.test(t)).map((t) => t.slice(6).toUpperCase())
  const missingRelated = item.related.filter((code) => !related.some((r) => r.code === code))

  return (
    <>
      <PageHeader
        title={item.title}
        crumbs={[['Marketing intelligence', '/marketing/intelligence']]}
        lead={<><span className={CODE}>{item.code}</span> · version {item.version} · {humanise(item.category)}</>}
        actions={<><EvidenceClassTag value={item.evidence_class} /><ConfidenceTag value={item.confidence} /><StatusTag status={item.status} /></>}
      />
      <Notice error={q.error} ok={q.ok} />
      {item.status !== 'approved' ? (
        <Caveat>
          {archived ? 'This item is archived and is not in use.' : `This version is ${item.status === 'in_review' ? 'in review' : 'a draft'}. It is not master intelligence until someone with that permission approves this exact text.`}
        </Caveat>
      ) : null}
      {item.evidence_class === 'external_expert' ? <Caveat>An external recommendation: one person&apos;s informed opinion. It is not a platform rule and we have not tested it ourselves.</Caveat> : null}

      <Panel
        title="Item"
        actions={
          <>
            {item.status === 'draft' && can('write') ? (
              <form action={sendKnowledgeForReview}><input type="hidden" name="id" value={id} /><button type="submit" className={BUTTON_SMALL}>Send for review</button></form>
            ) : null}
            {item.status === 'in_review' && can('write') ? (
              <form action={returnKnowledgeToDraft}><input type="hidden" name="id" value={id} /><button type="submit" className={BUTTON_SMALL}>Return to draft</button></form>
            ) : null}
            {(item.status === 'draft' || item.status === 'in_review') && can('publish_master') ? (
              <form action={approveKnowledge}>
                <input type="hidden" name="id" value={id} /><input type="hidden" name="version" value={item.version} />
                <button type="submit" className={BUTTON_SMALL}>Approve version {item.version}</button>
              </form>
            ) : null}
            {can('write') && (item.status !== 'approved' || can('publish_master')) ? (
              <form action={archiveKnowledge}>
                <input type="hidden" name="id" value={id} /><input type="hidden" name="restore" value={archived ? '1' : '0'} />
                <button type="submit" className={archived ? BUTTON_SMALL : BUTTON_DANGER}>{archived ? 'Restore as draft' : 'Archive'}</button>
              </form>
            ) : null}
          </>
        }
      >
        <dl className="flex flex-col gap-4">
          <Fact label="Body">{item.body}</Fact>
          <div className={GRID2}>
            <Fact label="Category">{humanise(item.category)}</Fact>
            <Fact label="Evidence class"><EvidenceClassTag value={item.evidence_class} /></Fact>
            <Fact label="Confidence">{humanise(item.confidence)}</Fact>
            <Fact label="Tags">{item.tags.join(', ')}</Fact>
            <Fact label="Where it comes from">{item.provenance ? PROVENANCE[item.provenance as keyof typeof PROVENANCE] ?? item.provenance : null}</Fact>
            <Fact label="How far the source was checked">{SOURCE_CHECK[item.tags.find((t) => t in SOURCE_CHECK) ?? ''] ?? null}</Fact>
            <Fact label="Angles it bears on">
              {angleTags.length ? <span className="flex flex-wrap gap-x-3 gap-y-1">{angleTags.map((a) => <Link key={a} href={`/marketing/playbooks/${a.split('-')[0]}?tab=angles#${a}`} className={LINK}>{a}</Link>)}</span> : null}
            </Fact>
            <Fact label="Source">{item.source}</Fact>
            <Fact label="Source link">{item.source_url ? <a href={item.source_url} target="_blank" rel="noreferrer noopener" className={`${LINK} break-all`}>{item.source_url}</a> : null}</Fact>
            <Fact label="Treatments">
              {item.treatments.length
                ? <span className="flex flex-wrap gap-2">{item.treatments.map((t) => <Link key={t} href={`/marketing/playbooks/${t}`} className={LINK}>{t}</Link>)}</span>
                : 'All treatments'}
            </Fact>
            <Fact label="Markets">{item.markets.length ? item.markets.join(', ') : 'All markets'}</Fact>
            <Fact label="Status"><StatusTag status={item.status} /></Fact>
            <Fact label="Version">{item.version}</Fact>
            <Fact label="Author">{name(item.author)}</Fact>
            <Fact label="Approved by">{item.status === 'approved' ? name(item.approved_by) : null}</Fact>
            <Fact label="Last reviewed">{item.last_reviewed ? fmtDate(item.last_reviewed) : null}</Fact>
            <Fact label="Created">{fmtWhen(item.created_at)}</Fact>
            <Fact label="Last changed">{fmtWhen(item.updated_at)}</Fact>
          </div>
        </dl>
      </Panel>

      <Panel title="Related items" note="Items this one cites, and items that cite it.">
        {related.length || referencedBy.length || missingRelated.length ? (
          <ul className="flex flex-col gap-1.5 text-sm">
            {related.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <span className={CODE}>{r.code}</span><Link href={`/marketing/intelligence/${r.id}`} className={LINK}>{r.title}</Link><StatusTag status={r.status} />
              </li>
            ))}
            {missingRelated.map((code) => (
              <li key={code} className="flex flex-wrap items-center gap-2 text-[var(--color-muted)]"><span className={CODE}>{code}</span> No item has this code.</li>
            ))}
            {referencedBy.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <Tag>Cites this</Tag><span className={CODE}>{r.code}</span><Link href={`/marketing/intelligence/${r.id}`} className={LINK}>{r.title}</Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">None. Add the codes of related items when editing.</p>
        )}
      </Panel>

      {can('write') && !archived ? (
        <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">Edit</summary>
          <form action={saveKnowledge} className="flex flex-col gap-4 border-t border-[var(--color-line)] p-4">
            <input type="hidden" name="id" value={id} />
            {item.status === 'approved' ? <Caveat>This item is approved. Saving a change makes version {item.version + 1} a draft that needs approval again; version {item.version} stays in the history.</Caveat> : null}
            <KnowledgeFields item={item} />
            <Field label="What changed and why" hint="Kept with the version."><input name="note" maxLength={200} className={INPUT} /></Field>
            <div><button type="submit" className={BUTTON_PRIMARY}>Save as version {item.version + 1}</button></div>
          </form>
        </details>
      ) : null}

      <Panel title="Version history" note="Every save is a version. Restoring an old one writes it as a new version on top; nothing is erased." id="versions">
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead><tr><th className={TH}>Version</th><th className={TH}>Saved</th><th className={TH}>By</th><th className={TH}>Note</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {history.map((v) => {
                const row = byVersion.get(v)
                const known = v === item.version || fieldsAt(v) !== null
                return (
                  <tr key={v}>
                    <td className={`${TD} whitespace-nowrap tabular-nums`}>v{v}{v === item.version ? <span className="ml-2"><Tag tone="info">Current</Tag></span> : null}</td>
                    <td className={`${TD} whitespace-nowrap`}>{row ? fmtWhen(row.created_at) : v === 1 ? fmtWhen(item.created_at) : '—'}</td>
                    <td className={TD}>{row ? name(row.created_by) : v === 1 ? name(item.author) : '—'}</td>
                    <td className={TD}>{row?.note ?? (v === 1 ? 'First version' : known ? '' : 'Not recorded')}</td>
                    <td className={TD}>
                      {v !== item.version && known ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Link href={`${base}?compare=${v}#compare`} className={BUTTON_SMALL} aria-current={compare === v ? 'true' : undefined}>Compare with current</Link>
                          {can('write') && !archived ? (
                            <form action={restoreKnowledge}>
                              <input type="hidden" name="id" value={id} /><input type="hidden" name="version" value={v} />
                              <button type="submit" className={BUTTON_SMALL}>Restore this version</button>
                            </form>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {compared ? (
        <Panel title={`Version ${compare} compared with the current version ${item.version}`} id="compare" actions={<Link href={`${base}#versions`} className={BUTTON_SMALL}>Close</Link>}>
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Field</th><th className={TH}>Version {compare}</th><th className={TH}>Current (v{item.version})</th></tr></thead>
              <tbody>
                {FIELD_LABELS.map(([key, label]) => {
                  const before = show(key, compared[key])
                  const after = show(key, current[key])
                  const changed = before !== after
                  return (
                    <tr key={key} className={changed ? 'bg-amber-50/60' : undefined}>
                      <th scope="row" className={`${TD} whitespace-nowrap text-left text-xs font-medium text-[var(--color-muted)]`}>
                        {label}{changed ? <span className="ml-2"><Tag tone="wait">Changed</Tag></span> : null}
                      </th>
                      <td className={`${TD} min-w-56 whitespace-pre-wrap break-words`}>{before || <span className="text-[var(--color-muted)]">—</span>}</td>
                      <td className={`${TD} min-w-56 whitespace-pre-wrap break-words`}>{changed ? (after || <span className="text-[var(--color-muted)]">—</span>) : <span className="text-[var(--color-muted)]">Same</span>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : q.compare ? (
        <Panel title="Compare" id="compare"><p className="text-sm text-[var(--color-muted)]">That version was not recorded or is the current one, so there is nothing to compare.</p></Panel>
      ) : null}

      <Panel title="Comments" id="comments" note="Discussion about this item, kept with it.">
        <div className="flex flex-col gap-4">
          {comments.length ? (
            <ul className="flex flex-col gap-3">
              {comments.map((c) => (
                <li key={c.id} className="border-l-2 border-[var(--color-line)] pl-3">
                  <p className="text-xs text-[var(--color-muted)]">{c.author_id === session.id ? 'You' : name(c.author_id)} · {fmtWhen(c.created_at)}</p>
                  <p className="whitespace-pre-wrap break-words text-sm">{c.body}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--color-muted)]">No comments yet.</p>
          )}
          {can('write') ? (
            <form action={commentOnKnowledge} className="flex flex-col gap-2">
              <input type="hidden" name="id" value={id} />
              <Field label="Add a comment"><textarea name="body" required maxLength={4000} className={TEXTAREA} /></Field>
              <div><button type="submit" className={BUTTON}>Comment</button></div>
            </form>
          ) : null}
        </div>
      </Panel>
    </>
  )
}
