import Link from 'next/link'
import { AssetUploader } from '@/components/marketing/library-uploader'
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Empty, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TH, Tag, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import { FORMATS, type Asset, type Brief, type Client, type Treatment } from '@/lib/marketing/types'
import { bulkAssets } from './actions'
import { ASSET_BUCKET, ASSET_KINDS, ASSET_SOURCES, ASSET_STATUSES, fmtBytes, mediaOf } from './rules'

export const dynamic = 'force-dynamic'

const PAGE = 120
const SOURCE_TONE = { upload: 'quiet', generated: 'info', import: 'info', external_link: 'wait' } as const

interface Query {
  view?: string; client?: string; treatment?: string; kind?: string; status?: string; format?: string; source?: string; tag?: string; fav?: string; q?: string
  new?: string; error?: string; ok?: string
}

/**
 * The creative library: every file the agency holds for its clients, with how
 * it came to exist and where it stands in review. The files are private. A
 * thumbnail here is a link signed on the server for an hour, for a member of
 * marketing staff, and nothing else can open it.
 */
export default async function LibraryPage({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams
  const { db, can } = await requireMarketing()

  const [clients, treatments, briefs] = await Promise.all([
    list<Client>(db.from('mkt_clients').select('*').order('name'), 'clients'),
    list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false).order('sort'), 'treatments'),
    list<Pick<Brief, 'id' | 'code' | 'client_id'>>(db.from('mkt_briefs').select('id, code, client_id').neq('status', 'archived').order('updated_at', { ascending: false }).limit(300), 'briefs'),
  ])
  const client = clients.find((c) => c.code === (q.client ?? '').toUpperCase())
  const treatment = treatments.find((t) => t.code === q.treatment)
  const status = ASSET_STATUSES.find((s) => s === q.status)
  const kind = q.kind && ASSET_KINDS[q.kind] ? q.kind : ''
  const format = q.format && FORMATS[q.format] ? q.format : ''
  const source = q.source && ASSET_SOURCES[q.source] ? q.source : ''
  const tag = (q.tag ?? '').trim().toLowerCase().slice(0, 40)
  // PostgREST reads , ( ) and quotes as syntax inside or(); a search term has no use for them.
  const term = (q.q ?? '').replace(/[,()"'\\%*]/g, ' ').trim().slice(0, 80)
  const table = q.view === 'table'

  let query = db.from('mkt_assets').select('*').order('updated_at', { ascending: false }).limit(PAGE + 1)
  if (q.client === 'master') query = query.is('client_id', null)
  else if (client) query = query.eq('client_id', client.id)
  if (treatment) query = query.eq('treatment_id', treatment.id)
  if (kind) query = query.eq('kind', kind)
  query = status ? query.eq('status', status) : query.neq('status', 'archived')
  if (format) query = query.eq('format', format)
  if (source) query = query.eq('source', source)
  if (tag) query = query.contains('tags', [tag])
  if (q.fav === '1') query = query.eq('favorite', true)
  if (term) query = query.or(`title.ilike.%${term}%,code.ilike.%${term}%`)
  const found = await list<Asset>(query, 'assets')
  const assets = found.slice(0, PAGE)

  const paths = assets.filter((a) => a.storage_path && mediaOf(a.mime) === 'image').map((a) => a.storage_path!)
  const thumbs = new Map<string, string>()
  if (paths.length) {
    const { data } = await db.storage.from(ASSET_BUCKET).createSignedUrls(paths, 3600)
    for (const row of data ?? []) if (row.path && row.signedUrl && !row.error) thumbs.set(row.path, row.signedUrl)
  }

  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const params = new URLSearchParams()
  for (const key of ['client', 'treatment', 'kind', 'status', 'format', 'source', 'tag', 'fav', 'q'] as const) if (q[key]) params.set(key, q[key]!)
  const filtered = params.size > 0
  const here = (view: 'gallery' | 'table') => {
    const p = new URLSearchParams(params)
    if (view === 'table') p.set('view', 'table')
    return `/marketing/library${p.size ? `?${p}` : ''}`
  }
  const back = here(table ? 'table' : 'gallery')
  const tags = [...new Set(assets.flatMap((a) => a.tags))].sort().slice(0, 60)

  const tile = (a: Asset) => {
    const media = mediaOf(a.mime)
    const thumb = a.storage_path ? thumbs.get(a.storage_path) : undefined
    return thumb ? (
      // A signed, short-lived link to a private object: next/image would need the storage host configured and would cache what must expire.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={thumb} alt="" loading="lazy" className="h-full w-full object-cover" />
    ) : (
      <span className="flex h-full w-full flex-col items-center justify-center gap-1 px-2 text-center text-xs text-[var(--color-muted)]">
        <span className="font-medium text-[var(--color-ink)]">{a.source === 'external_link' && !a.storage_path ? 'External link' : media === 'video' ? 'Video' : media === 'document' ? 'PDF' : media === 'image' ? 'Image' : 'File'}</span>
        <span>{a.source === 'external_link' && !a.storage_path ? 'Held elsewhere' : media === 'video' && a.duration_s ? `${Number(a.duration_s)}s` : media === 'image' ? 'Preview unavailable' : fmtBytes(a.bytes)}</span>
      </span>
    )
  }
  const tagsOf = (a: Asset) => (
    <>
      <StatusTag status={a.status} />
      <Tag tone={SOURCE_TONE[a.source]}>{ASSET_SOURCES[a.source]}</Tag>
      <Tag>v{a.version}</Tag>
      {a.favorite ? <Tag tone="info">Favourite</Tag> : null}
    </>
  )

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Creative library"
        lead="Every image, video and document held for clients: where it came from, what it was made for, who holds the rights and where it stands in review."
        crumbs={[['Marketing OS', '/marketing']]}
        actions={<>{can('write') ? <Link href={`${back}${back.includes('?') ? '&' : '?'}new=1#add`} className={BUTTON_PRIMARY}>Add asset</Link> : null}<Link href="/marketing/studio" className={BUTTON}>Creative Studio</Link><a href={`/marketing/library/export${params.size ? `?${params}` : ''}`} className={BUTTON}>Export CSV</a></>}
      />
      <Notice error={q.error} ok={q.ok} />

      {can('write') ? (
        <details id="add" open={q.new === '1'} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">Add an asset</summary>
          <div className="border-t border-[var(--color-line)] p-4">
            <AssetUploader
              back={`${back}${back.includes('?') ? '&' : '?'}new=1#add`}
              clients={clients.filter((c) => c.status !== 'archived').map((c) => ({ id: c.id, code: c.code, name: c.name }))}
              briefs={briefs.map((b) => ({ id: b.id, code: b.code, clientId: b.client_id }))}
              clientId={client?.id ?? ''}
            />
          </div>
        </details>
      ) : null}

      <form method="get" className="grid grid-cols-2 gap-2 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3 sm:grid-cols-3 lg:grid-cols-5">
        {table ? <input type="hidden" name="view" value="table" /> : null}
        <label className="col-span-2 flex flex-col gap-1 text-xs text-[var(--color-muted)] sm:col-span-3 lg:col-span-1">
          Search
          <input name="q" defaultValue={term} placeholder="Title or code" className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Client
          <select name="client" defaultValue={q.client === 'master' ? 'master' : client?.code ?? ''} className={INPUT}>
            <option value="">All</option>
            <option value="master">Master library</option>
            {clients.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Treatment
          <select name="treatment" defaultValue={treatment?.code ?? ''} className={INPUT}>
            <option value="">All</option>
            {treatments.map((t) => <option key={t.id} value={t.code}>{t.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Kind
          <select name="kind" defaultValue={kind} className={INPUT}>
            <option value="">All</option>
            {Object.entries(ASSET_KINDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Status
          <select name="status" defaultValue={status ?? ''} className={INPUT}>
            <option value="">Open (not archived)</option>
            {ASSET_STATUSES.map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Format
          <select name="format" defaultValue={format} className={INPUT}>
            <option value="">All</option>
            {Object.entries(FORMATS).map(([key, f]) => <option key={key} value={key}>{f.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Source
          <select name="source" defaultValue={source} className={INPUT}>
            <option value="">All</option>
            {Object.entries(ASSET_SOURCES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          Tag
          <input name="tag" defaultValue={tag} list="library-tags" className={INPUT} />
          <datalist id="library-tags">{tags.map((t) => <option key={t} value={t} />)}</datalist>
        </label>
        <label className="flex items-center gap-2 self-end pb-1.5 text-sm">
          <input type="checkbox" name="fav" value="1" defaultChecked={q.fav === '1'} /> Favourites only
        </label>
        <div className="flex items-end gap-3">
          <button type="submit" className={BUTTON}>Filter</button>
          {filtered ? <Link href={table ? '/marketing/library?view=table' : '/marketing/library'} className={`${LINK} pb-1.5 text-xs`}>Clear</Link> : null}
        </div>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-muted)]">
        <p>
          {assets.length} asset{assets.length === 1 ? '' : 's'}
          {found.length > PAGE ? ` shown, the most recently changed. There are more: narrow the filter to see them.` : ''}
        </p>
        <nav aria-label="View" className="flex gap-1">
          <Link href={here('gallery')} aria-current={table ? undefined : 'page'} className={`${BUTTON_SMALL} ${table ? '' : 'border-[var(--color-ink)] font-medium'}`}>Gallery</Link>
          <Link href={here('table')} aria-current={table ? 'page' : undefined} className={`${BUTTON_SMALL} ${table ? 'border-[var(--color-ink)] font-medium' : ''}`}>Table</Link>
        </nav>
      </div>

      {!assets.length ? (
        <Empty action={can('write') ? <Link href="/marketing/library?new=1#add" className={BUTTON_PRIMARY}>Add the first asset</Link> : undefined}>
          {filtered ? 'No asset matches this filter.' : 'The library is empty. Add logos, clinic photography and finished creatives here, or register a generated file from a brief in the Creative Studio.'}
        </Empty>
      ) : (
        <form action={bulkAssets} className="flex flex-col gap-3">
          <input type="hidden" name="back" value={back} />
          {table ? (
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead>
                  <tr>
                    <th className={TH}><span className="sr-only">Select</span></th>
                    <th className={TH}>Title</th><th className={TH}>Code</th><th className={TH}>Client</th><th className={TH}>Kind</th><th className={TH}>Format</th>
                    <th className={TH}>Status</th><th className={TH}>Source</th><th className={TH}>Size</th><th className={TH}>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {assets.map((a) => (
                    <tr key={a.id}>
                      <td className={TD}>{can('write') ? <input type="checkbox" name="ids" value={a.id} aria-label={`Select ${a.title}`} /> : null}</td>
                      <td className={TD}><Link href={`/marketing/library/${a.id}`} className={LINK}>{a.title}</Link>{a.favorite ? <span className="ml-2"><Tag tone="info">Favourite</Tag></span> : null}</td>
                      <td className={TD}>{a.code ? <span className={`${CODE} break-all`}>{a.code}</span> : '—'}</td>
                      <td className={TD}>{a.client_id ? clientOf.get(a.client_id)?.name ?? '—' : 'Master'}</td>
                      <td className={`${TD} whitespace-nowrap`}>{ASSET_KINDS[a.kind] ?? a.kind}</td>
                      <td className={`${TD} whitespace-nowrap`}>{a.format ? FORMATS[a.format]?.label ?? a.format : '—'}</td>
                      <td className={TD}><span className="flex flex-wrap gap-1"><StatusTag status={a.status} /><Tag>v{a.version}</Tag></span></td>
                      <td className={TD}><Tag tone={SOURCE_TONE[a.source]}>{ASSET_SOURCES[a.source]}</Tag></td>
                      <td className={`${TD} whitespace-nowrap tabular-nums`}>{fmtBytes(a.bytes)}</td>
                      <td className={`${TD} whitespace-nowrap text-[var(--color-muted)]`}>{fmtDate(a.updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {assets.map((a) => (
                <li key={a.id} className="flex flex-col overflow-hidden rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
                  <Link href={`/marketing/library/${a.id}`} aria-label={`Open ${a.title}`} className="block aspect-[4/5] bg-[var(--color-page)]">{tile(a)}</Link>
                  <div className="flex flex-1 flex-col gap-1.5 p-2">
                    <div className="flex items-start gap-2">
                      {can('write') ? <input type="checkbox" name="ids" value={a.id} aria-label={`Select ${a.title}`} className="mt-1" /> : null}
                      <Link href={`/marketing/library/${a.id}`} className="min-w-0 break-words text-sm font-medium leading-5 hover:underline">{a.title}</Link>
                    </div>
                    {a.code ? <p className="break-all font-mono text-[10px] leading-4 text-[var(--color-muted)]">{a.code}</p> : null}
                    <p className="text-xs text-[var(--color-muted)]">{a.client_id ? clientOf.get(a.client_id)?.name ?? '—' : 'Master library'}</p>
                    <p className="mt-auto flex flex-wrap gap-1">{tagsOf(a)}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {can('write') ? (
            <Panel title="With the ticked assets">
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
                  Tag to add
                  <input name="tag" list="library-tags" maxLength={40} className={`${INPUT} sm:w-48`} />
                </label>
                <button type="submit" name="op" value="tag" className={BUTTON}>Add tag</button>
                <button type="submit" name="op" value="favorite" className={BUTTON}>Mark favourite</button>
                <button type="submit" name="op" value="unfavorite" className={BUTTON}>Unmark favourite</button>
                <button type="submit" name="op" value="archive" className={`${BUTTON_DANGER} px-3 py-1.5 text-sm`}>Archive</button>
              </div>
              <p className="mt-2 text-xs text-[var(--color-muted)]">Archiving hides an asset from this list and withdraws any approval. The file is kept and the asset can be restored from its page.</p>
            </Panel>
          ) : null}
        </form>
      )}
    </div>
  )
}
