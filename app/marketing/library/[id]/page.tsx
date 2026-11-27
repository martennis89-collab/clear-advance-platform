import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AssetUploader } from '@/components/marketing/library-uploader'
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Fact, Field, Figure, GRID2, GRID4, INPUT, LINK, Notice, PageHeader, Panel, SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { COMPLIANCE_CHECKLIST } from '@/lib/marketing/brief'
import { hrefFor } from '@/lib/marketing/links'
import { div, fmtCount, fmtMoney, fmtRate } from '@/lib/marketing/metrics'
import { list, must, type Db } from '@/lib/marketing/service'
import { FORMATS, type Ad, type Angle, type Asset, type Brief, type Client, type Concept, type DataSource, type Experiment, type ExperimentVariant, type Hook, type Performance, type Treatment } from '@/lib/marketing/types'
import { Comments, namesOf, type CommentRow } from '../../studio/people'
import {
  approveAsset, archiveAsset, commentOnAsset, markAssetReady, requestAssetRevision, restoreAsset, saveAssetReview, sendAssetForReview, setAssetTags, toggleFavorite, updateAsset,
} from '../actions'
import { ASSET_BUCKET, ASSET_KINDS, ASSET_SOURCES, fmtBytes, mediaOf } from '../rules'

export const dynamic = 'force-dynamic'

const SOURCE_TONE = { upload: 'quiet', generated: 'info', import: 'info', external_link: 'wait' } as const

interface ApprovalRow {
  id: string; status: 'approved' | 'ready' | 'invalidated' | 'revoked'; asset_version: number
  sha256: string | null; storage_path: string | null; external_url: string | null; changed: string[]; decided_by: string | null; decided_at: string
}
const APPROVAL_LABEL: Record<ApprovalRow['status'], string> = { approved: 'Approved', ready: 'Ready to publish', invalidated: 'Approval lost: approved content changed', revoked: 'Approval withdrawn' }
const APPROVAL_TONE = { approved: 'good', ready: 'good', invalidated: 'stop', revoked: 'quiet' } as const

/** Every version of one creative: up to the first, then down through everything made from it. */
async function versionChain(db: Db, asset: Asset): Promise<Asset[]> {
  let root = asset
  for (let i = 0; i < 25 && root.parent_id; i++) {
    const parent = (await must(db.from('mkt_assets').select('*').eq('id', root.parent_id).maybeSingle(), 'parent')) as unknown as Asset | null
    if (!parent) break
    root = parent
  }
  const chain = new Map<string, Asset>([[root.id, root]])
  let frontier = [root.id]
  for (let i = 0; i < 25 && frontier.length; i++) {
    const children = await list<Asset>(db.from('mkt_assets').select('*').in('parent_id', frontier), 'versions')
    frontier = children.filter((c) => !chain.has(c.id)).map((c) => c.id)
    for (const child of children) chain.set(child.id, child)
  }
  return [...chain.values()].sort((a, b) => b.version - a.version || (a.created_at < b.created_at ? 1 : -1))
}

function Preview({ asset, url }: { asset: Asset; url: string | null }) {
  const media = mediaOf(asset.mime)
  if (!asset.storage_path) {
    return asset.external_url ? (
      <p className="text-sm">
        Held elsewhere: <a href={asset.external_url} target="_blank" rel="noopener noreferrer" className={`${LINK} break-all`}>{asset.external_url}</a>
        <span className="mt-1 block text-xs text-[var(--color-muted)]">An external link. The file is not stored here, so there is no preview and nothing was checked about it.</span>
      </p>
    ) : <p className="text-sm text-[var(--color-muted)]">No file.</p>
  }
  if (!url) return <p className="text-sm text-[var(--color-muted)]">The file could not be opened from storage. It may have been removed, or storage is not available in this environment.</p>
  if (media === 'image') {
    // A signed link to a private object, valid for an hour: not something next/image should fetch and cache.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt={asset.title} className="max-h-[32rem] w-auto max-w-full rounded border border-[var(--color-line)]" />
  }
  if (media === 'video') return <video src={url} controls preload="metadata" className="max-h-[32rem] w-auto max-w-full rounded border border-[var(--color-line)]" />
  return <p className="text-sm"><a href={url} target="_blank" rel="noopener noreferrer" className={LINK}>Open the PDF</a> <span className="text-[var(--color-muted)]">(link valid for one hour)</span></p>
}

export default async function AssetPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ compare?: string; error?: string; ok?: string }> }) {
  const { id } = await params
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const asset = (await must(db.from('mkt_assets').select('*').eq('id', id).maybeSingle(), 'asset')) as unknown as Asset | null
  if (!asset) notFound()

  const one = async <T,>(table: string, key: string | null): Promise<T | null> => (key ? ((await must(db.from(table).select('*').eq('id', key).maybeSingle(), table)) as unknown as T | null) : null)
  const [client, brief, concept, angle, hook, treatments, chain, ads, variants, comments] = await Promise.all([
    one<Client>('mkt_clients', asset.client_id),
    one<Brief>('mkt_briefs', asset.brief_id),
    one<Concept>('mkt_concepts', asset.concept_id),
    one<Angle>('mkt_angles', asset.angle_id),
    one<Hook>('mkt_hooks', asset.hook_id),
    list<Treatment>(db.from('mkt_treatments').select('*').order('sort'), 'treatments'),
    versionChain(db, asset),
    list<Ad>(db.from('mkt_ads').select('*').eq('asset_id', asset.id).order('created_at', { ascending: false }), 'ads'),
    list<ExperimentVariant>(db.from('mkt_experiment_variants').select('*').eq('asset_id', asset.id), 'variants'),
    list<CommentRow>(db.from('mkt_comments').select('id, body, author_id, created_at').eq('entity_type', 'asset').eq('entity_id', asset.id).order('created_at'), 'comments'),
  ])
  // Written by the database on every approval, readiness, withdrawal and invalidation (0039); nobody writes it by hand.
  const approvals = await list<ApprovalRow>(db.from('mkt_asset_approvals').select('*').eq('asset_id', asset.id).order('decided_at', { ascending: false }).limit(100), 'approval history')
  const [campaigns, experiments, figures] = await Promise.all([
    ads.length ? list<{ id: string; name: string }>(db.from('mkt_campaigns').select('id, name').in('id', [...new Set(ads.map((a) => a.campaign_id))]), 'campaigns') : [],
    variants.length ? list<Experiment>(db.from('mkt_experiments').select('*').in('id', [...new Set(variants.map((v) => v.experiment_id))]), 'experiments') : [],
    ads.length ? list<Pick<Performance, 'spend' | 'impressions' | 'clicks' | 'source' | 'day'>>(db.from('mkt_performance').select('spend, impressions, clicks, source, day').in('ad_id', ads.map((a) => a.id)), 'figures') : [],
  ])
  const nameOf = await namesOf(db, [asset.created_by, asset.approved_by, ...comments.map((c) => c.author_id), ...approvals.map((a) => a.decided_by)], session.id)
  const approvedNow = asset.status === 'approved' || asset.status === 'ready'

  const other = q.compare && q.compare !== asset.id ? chain.find((a) => a.id === q.compare) : undefined
  const storage = db.storage.from(ASSET_BUCKET)
  const sign = async (path: string | null, download?: string): Promise<string | null> => {
    if (!path) return null
    const { data } = await storage.createSignedUrl(path, 3600, download ? { download } : undefined)
    return data?.signedUrl ?? null
  }
  const fileName = asset.storage_path ? `${(asset.code ?? asset.title).replace(/[^A-Za-z0-9_-]+/g, '_')}.${asset.storage_path.split('.').pop()}` : ''
  const [url, otherUrl, downloadUrl] = await Promise.all([
    sign(asset.storage_path), sign(other?.storage_path ?? null),
    can('write') ? sign(asset.storage_path, fileName) : Promise.resolve(null),
  ])

  const here = `/marketing/library/${asset.id}`
  const treatment = treatments.find((t) => t.id === asset.treatment_id)
  const campaignOf = new Map(campaigns.map((c) => [c.id, c.name]))
  const media = mediaOf(asset.mime)
  const ticked = COMPLIANCE_CHECKLIST.filter(([key]) => asset.compliance?.[key]).length
  const canEdit = can('write')

  // Sums are kept per source: a figure typed by hand and one from an imported file are not the same kind of evidence.
  const bySource = new Map<DataSource, { spend: number; impressions: number; clicks: number; from: string; to: string }>()
  for (const f of figures) {
    const sum = bySource.get(f.source) ?? { spend: 0, impressions: 0, clicks: 0, from: f.day, to: f.day }
    sum.spend += Number(f.spend); sum.impressions += Number(f.impressions); sum.clicks += Number(f.clicks)
    if (f.day < sum.from) sum.from = f.day
    if (f.day > sum.to) sum.to = f.day
    bySource.set(f.source, sum)
  }

  const facts = (a: Asset) => (
    <>
      <Fact label="Dimensions">{a.width && a.height ? `${a.width} × ${a.height} px` : null}</Fact>
      <Fact label="Duration">{a.duration_s ? `${Number(a.duration_s)} s` : null}</Fact>
      <Fact label="Size">{a.bytes ? fmtBytes(a.bytes) : null}</Fact>
      <Fact label="Type">{a.mime}</Fact>
    </>
  )

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={asset.title}
        crumbs={[['Marketing OS', '/marketing'], ['Creative library', '/marketing/library']]}
        lead={
          <span className="flex flex-wrap items-center gap-2">
            {asset.code ? <span className={`${CODE} break-all`}>{asset.code}</span> : null}
            <StatusTag status={asset.status} /><Tag tone={SOURCE_TONE[asset.source]}>{ASSET_SOURCES[asset.source]}</Tag><Tag>v{asset.version}</Tag>
            {asset.favorite ? <Tag tone="info">Favourite</Tag> : null}
          </span>
        }
        actions={
          <>
            {canEdit ? (
              <form action={toggleFavorite}><input type="hidden" name="id" value={asset.id} /><button type="submit" className={BUTTON} aria-pressed={asset.favorite}>{asset.favorite ? 'Remove favourite' : 'Mark favourite'}</button></form>
            ) : null}
            {downloadUrl ? <a href={downloadUrl} className={BUTTON}>Authorised download</a> : null}
          </>
        }
      />
      <Notice error={q.error} ok={q.ok} />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Preview" note={asset.storage_path ? 'Opened through a link signed for you, valid for one hour. The file is not public.' : undefined}>
          <Preview asset={asset} url={url} />
        </Panel>

        <Panel title="What it is">
          <dl className="grid grid-cols-2 gap-3">
            <Fact label="Client">{client ? <Link href={hrefFor('client', client.id, client.code)} className={LINK}>{client.name}</Link> : 'Master library'}</Fact>
            <Fact label="Kind">{ASSET_KINDS[asset.kind] ?? asset.kind}</Fact>
            <Fact label="Treatment">{treatment ? <Link href={hrefFor('playbook', treatment.id, treatment.code)} className={LINK}>{treatment.name}</Link> : null}</Fact>
            <Fact label="Format">{asset.format ? FORMATS[asset.format]?.label ?? asset.format : null}</Fact>
            <Fact label="Brief">{brief ? <Link href={hrefFor('brief', brief.id)} className={`${LINK} break-all font-mono text-xs`}>{brief.code}</Link> : null}</Fact>
            <Fact label="Concept">{concept ? <Link href={hrefFor('concept', concept.id, concept.code)} className={LINK}>{concept.code} — {concept.title}</Link> : null}</Fact>
            <Fact label="Angle">{angle ? <Link href={hrefFor('angle', angle.id, angle.code)} className={LINK}>{angle.code} — {angle.title}</Link> : null}</Fact>
            <Fact label="Hook">{hook && concept ? <Link href={hrefFor('concept', concept.id, concept.code)} className={LINK}>{hook.short_code} — {hook.text}</Link> : null}</Fact>
            {facts(asset)}
            <Fact label="Provider">{asset.provider}</Fact>
            <Fact label="Model">{asset.model}</Fact>
            <Fact label="External job id">{asset.external_job_id}</Fact>
            <Fact label="Added">{fmtDate(asset.created_at)} · {nameOf(asset.created_by)}</Fact>
            <Fact label="Updated">{fmtWhen(asset.updated_at)}</Fact>
            <Fact label="Approved by">{asset.status === 'approved' || asset.status === 'ready' ? nameOf(asset.approved_by) : 'Not approved'}</Fact>
            <div className="col-span-2"><Fact label="SHA-256 (computed in the uploader's browser)">{asset.sha256 ? <span className="break-all font-mono text-[11px]">{asset.sha256}</span> : null}</Fact></div>
            <div className="col-span-2">
              <Fact label="Usage rights">
                {asset.rights}
                <span className="mt-1 block">{asset.rights_confirmed ? <Tag tone="good">Rights confirmed</Tag> : <Tag tone="wait">Rights not confirmed</Tag>}</span>
              </Fact>
            </div>
            <div className="col-span-2">
              <Fact label="Patient imagery">
                {asset.contains_patient ? (asset.patient_consent_ref ? `Shows an identifiable patient. Consent reference: ${asset.patient_consent_ref}` : 'Shows an identifiable patient. No consent reference on file.') : 'No identifiable patient.'}
              </Fact>
            </div>
          </dl>
        </Panel>
      </div>

      {asset.prompt ? (
        <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">
            Original prompt
            <span className="ml-2 font-normal text-[var(--color-muted)]">{brief ? `from brief ${brief.code}, as it stood when this asset was recorded` : 'as recorded with the asset'}</span>
          </summary>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-[var(--color-line)] p-4 font-mono text-xs leading-5">{asset.prompt}</pre>
        </details>
      ) : null}

      <Panel title="Tags">
        {canEdit ? (
          <form action={setAssetTags} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="id" value={asset.id} />
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-medium text-[var(--color-muted)]">
              Comma separated
              <input name="tags" defaultValue={asset.tags.join(', ')} className={INPUT} />
            </label>
            <button type="submit" className={BUTTON}>Save tags</button>
          </form>
        ) : asset.tags.length ? (
          <p className="flex flex-wrap gap-1">{asset.tags.map((t) => <Tag key={t}>{t}</Tag>)}</p>
        ) : <p className="text-sm text-[var(--color-muted)]">No tags.</p>}
      </Panel>

      {canEdit ? (
        <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]" id="edit">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">Edit details</summary>
          <form action={updateAsset} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-4">
            <input type="hidden" name="id" value={asset.id} />
            {approvedNow ? (
              <Caveat>
                This creative is {asset.status === 'ready' ? 'ready to publish' : 'approved'}. Changing its kind, format, usage rights or patient details returns it to draft, and it must be approved again; the title and treatment do not.
                {asset.storage_path ? '' : ' Its link cannot be changed while it is approved: upload a new version instead.'}
              </Caveat>
            ) : null}
            <div className={GRID2}>
              <Field label="Title"><input name="title" required maxLength={200} defaultValue={asset.title} className={INPUT} /></Field>
              <Field label="Kind">
                <select name="kind" defaultValue={asset.kind} className={INPUT}>{Object.entries(ASSET_KINDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
              </Field>
              <Field label="Treatment">
                <select name="treatment_id" defaultValue={asset.treatment_id ?? ''} className={INPUT}>
                  <option value="">None</option>
                  {treatments.filter((t) => !t.archived || t.id === asset.treatment_id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </Field>
              <Field label="Format">
                <select name="format" defaultValue={asset.format ?? ''} className={INPUT}>
                  <option value="">Not a creative format</option>
                  {Object.entries(FORMATS).map(([key, f]) => <option key={key} value={key}>{f.label}</option>)}
                </select>
              </Field>
              {!asset.storage_path ? <Field label="Link to the file" wide><input name="external_url" type="url" defaultValue={asset.external_url ?? ''} readOnly={approvedNow} className={INPUT} /></Field> : null}
              <Field label="Provider"><input name="provider" maxLength={80} defaultValue={asset.provider ?? ''} className={INPUT} /></Field>
              <Field label="Model"><input name="model" maxLength={120} defaultValue={asset.model ?? ''} className={INPUT} /></Field>
              <Field label="External job id" wide><input name="external_job_id" maxLength={200} defaultValue={asset.external_job_id ?? ''} className={INPUT} /></Field>
              <Field label="Usage rights" wide><textarea name="rights" defaultValue={asset.rights ?? ''} rows={2} className={TEXTAREA} /></Field>
            </div>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="rights_confirmed" defaultChecked={asset.rights_confirmed} className="mt-0.5" /> I confirm we hold the usage rights.</label>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="contains_patient" defaultChecked={asset.contains_patient} className="mt-0.5" /> Contains an identifiable patient.</label>
            <Field label="Consent reference" hint="Where the signed consent is filed. A reference only: never a patient's name or contact details. Kept only while the box above is ticked.">
              <input name="patient_consent_ref" maxLength={200} defaultValue={asset.patient_consent_ref ?? ''} className={INPUT} />
            </Field>
            <p className="text-xs text-[var(--color-muted)]">Client, brief, concept and the file itself are not edited: they are what this asset is. For a different file, use &ldquo;Upload a new version&rdquo; below; the approved version stays approved and stays on its ads.</p>
            <div><button type="submit" className={BUTTON_PRIMARY}>Save details</button></div>
          </form>
        </details>
      ) : null}

      <Panel id="review" title="Review" note={`${ticked} of ${COMPLIANCE_CHECKLIST.length} checklist items ticked.`}>
        <div className="flex flex-col gap-3">
          <Caveat>AI can assist review but a person approves; this checklist is not legal or clinical sign-off.</Caveat>
          {asset.review_note && !canEdit ? <Fact label="Review note">{asset.review_note}</Fact> : null}
          <form className="flex flex-col gap-3">
            <input type="hidden" name="id" value={asset.id} />
            <fieldset disabled={!canEdit || asset.status === 'archived'} className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
              <legend className="mb-2 text-xs font-medium text-[var(--color-muted)]">Compliance checklist — tick what you have checked yourself</legend>
              {COMPLIANCE_CHECKLIST.map(([key, label]) => (
                <label key={key} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="check" value={key} defaultChecked={Boolean(asset.compliance?.[key])} className="mt-0.5" />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
            {canEdit ? (
              <>
                <Field label="Review note" hint="Required when requesting a revision: say what has to change.">
                  <textarea name="review_note" defaultValue={asset.review_note ?? ''} rows={3} maxLength={4000} className={TEXTAREA} />
                </Field>
                {!asset.rights_confirmed ? <p className="text-xs text-amber-800">Usage rights are not confirmed. Approval will be refused until they are, under “Edit details”.</p> : null}
                {asset.contains_patient && !asset.patient_consent_ref?.trim() ? <p className="text-xs text-amber-800">This asset shows an identifiable patient and has no consent reference. Approval will be refused until it has one.</p> : null}
                <div className="flex flex-wrap gap-2">
                  {asset.status === 'archived' ? (
                    <button type="submit" formAction={restoreAsset} className={BUTTON}>Restore as draft</button>
                  ) : (
                    <>
                      <button type="submit" formAction={saveAssetReview} className={BUTTON}>Save checklist and note</button>
                      {asset.status === 'draft' || asset.status === 'revision_requested' ? <button type="submit" formAction={sendAssetForReview} className={BUTTON_PRIMARY}>Send for review</button> : null}
                      {asset.status !== 'revision_requested' ? <button type="submit" formAction={requestAssetRevision} className={BUTTON}>Request revision</button> : null}
                      {can('approve') && asset.status !== 'approved' && asset.status !== 'ready' ? <button type="submit" formAction={approveAsset} className={asset.status === 'in_review' ? BUTTON_PRIMARY : BUTTON}>Approve</button> : null}
                      {can('approve') && asset.status === 'approved' ? <button type="submit" formAction={markAssetReady} className={BUTTON_PRIMARY}>Mark ready to publish</button> : null}
                      <button type="submit" formAction={archiveAsset} className={`${BUTTON_DANGER} px-3 py-1.5 text-sm`}>Archive</button>
                    </>
                  )}
                </div>
                <p className="text-xs text-[var(--color-muted)]">
                  Every button saves the checklist and note as they stand. Approval needs every item ticked, confirmed usage rights and, for patient imagery, a consent reference; the database refuses it otherwise.
                  {can('approve') ? '' : ' Your role can send for review and request revisions, but not approve.'} “Ready to publish” is a statement about the file. Whether it is published, and whether it is delivering, is recorded on the ad.
                </p>
              </>
            ) : null}
          </form>
        </div>
      </Panel>

      <Panel id="versions" title="Versions" note="A changed file is a new version of the same creative, not an edit: the earlier file stays as it was reviewed.">
        <div className="flex flex-col gap-4">
          {chain.length > 1 ? (
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead><tr><th className={TH}>Version</th><th className={TH}>Title</th><th className={TH}>Status</th><th className={TH}>Added</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {chain.map((a) => (
                    <tr key={a.id}>
                      <td className={`${TD} whitespace-nowrap tabular-nums`}>v{a.version}{a.id === asset.id ? ' (this one)' : a.id === asset.parent_id ? ' (made from)' : a.parent_id === asset.id ? ' (made from this)' : ''}</td>
                      <td className={TD}>{a.id === asset.id ? a.title : <Link href={`/marketing/library/${a.id}`} className={LINK}>{a.title}</Link>}</td>
                      <td className={TD}><StatusTag status={a.status} /></td>
                      <td className={`${TD} whitespace-nowrap text-[var(--color-muted)]`}>{fmtDate(a.created_at)}</td>
                      <td className={TD}>{a.id !== asset.id ? <Link href={`${here}?compare=${a.id}#compare`} className={LINK}>Compare side by side</Link> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-[var(--color-muted)]">This is the only version.</p>
          )}

          {other ? (
            <div id="compare" className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium">v{asset.version} beside v{other.version}</h3>
                <Link href={`${here}#versions`} className={BUTTON_SMALL}>Close comparison</Link>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {([[asset, url], [other, otherUrl]] as [Asset, string | null][]).map(([a, u]) => (
                  <div key={a.id} className="flex flex-col gap-3 rounded border border-[var(--color-line)] p-3">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">v{a.version}{a.id === asset.id ? ' (this one)' : ''} <StatusTag status={a.status} /></p>
                    <Preview asset={a} url={u} />
                    <dl className="grid grid-cols-2 gap-2">
                      {facts(a)}
                      <Fact label="Added">{fmtDate(a.created_at)}</Fact>
                      <Fact label="Checklist">{COMPLIANCE_CHECKLIST.filter(([key]) => a.compliance?.[key]).length} of {COMPLIANCE_CHECKLIST.length} ticked</Fact>
                    </dl>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {canEdit && asset.status !== 'archived' ? (
            <details className="rounded border border-[var(--color-line)]">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Upload a new version</summary>
              <div className="border-t border-[var(--color-line)] p-3">
                <p className="mb-3 text-xs text-[var(--color-muted)]">The new version keeps this asset&apos;s client, brief, concept and name, counts the version up, and starts as a draft with an empty checklist: it is a different file and is reviewed as one.</p>
                <AssetUploader
                  back={`${here}#versions`}
                  clients={client ? [{ id: client.id, code: client.code, name: client.name }] : []}
                  clientId={client?.id ?? ''}
                  lockClient
                  parentId={asset.id}
                  defaults={{ title: asset.title, kind: asset.kind, rights: asset.rights ?? '', tags: asset.tags.join(', ') }}
                />
              </div>
            </details>
          ) : null}
        </div>
      </Panel>

      <Panel id="approvals" title="Approval history" note="Recorded by the database at every approval, readiness, withdrawal and invalidation. An approved creative whose approval-relevant detail changes loses its approval, and the line says what changed.">
        {approvals.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>When</th><th className={TH}>What</th><th className={TH}>Version</th><th className={TH}>By</th><th className={TH}>File at that moment</th><th className={TH}>Changed</th></tr></thead>
              <tbody>
                {approvals.map((h) => (
                  <tr key={h.id}>
                    <td className={`${TD} whitespace-nowrap`}>{fmtWhen(h.decided_at)}</td>
                    <td className={TD}><Tag tone={APPROVAL_TONE[h.status]}>{APPROVAL_LABEL[h.status]}</Tag></td>
                    <td className={`${TD} tabular-nums`}>v{h.asset_version}</td>
                    <td className={TD}>{h.decided_by ? nameOf(h.decided_by) : 'The system'}</td>
                    <td className={`${TD} break-all text-xs`}>{h.sha256 ? <span className={CODE} title={h.sha256}>{h.sha256.slice(0, 12)}…</span> : h.storage_path ?? h.external_url ?? '—'}</td>
                    <td className={`${TD} text-xs`}>{h.changed.length ? h.changed.map((c) => c.replaceAll('_', ' ')).join(', ') : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">This creative has not been approved yet.</p>
        )}
      </Panel>

      <Panel title="Where it is used" note="An ad carries an asset. Published is not delivering: the two are recorded separately, each with where the status came from.">
        {ads.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Ad</th><th className={TH}>Campaign</th><th className={TH}>Version on the ad</th><th className={TH}>Publication</th><th className={TH}>Delivery</th><th className={TH}>Last delivery seen</th><th className={TH}>Status from</th></tr></thead>
              <tbody>
                {ads.map((ad) => (
                  <tr key={ad.id}>
                    <td className={`${TD} break-all`}>{ad.name}</td>
                    <td className={TD}><Link href={hrefFor('campaign', ad.campaign_id)} className={LINK}>{campaignOf.get(ad.campaign_id) ?? 'Campaign'}</Link></td>
                    <td className={`${TD} whitespace-nowrap tabular-nums`} title={ad.asset_sha256 ?? undefined}>{ad.asset_version ? `v${ad.asset_version}` : '—'}</td>
                    <td className={TD}><StatusTag status={ad.publication_status} /></td>
                    <td className={TD}><Tag tone={ad.delivery_status === 'delivering' ? 'good' : ad.delivery_status === 'unknown' ? 'wait' : 'quiet'}>{ad.delivery_status.replaceAll('_', ' ')}</Tag></td>
                    <td className={`${TD} whitespace-nowrap`}>{fmtDate(ad.last_delivery_on)}</td>
                    <td className={TD}><SourceTag source={ad.status_source} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">No ad carries this asset yet. An ad is linked to its asset on the campaign page.</p>
        )}

        {ads.length ? (
          <div className="mt-4 flex flex-col gap-3">
            <h3 className="text-sm font-medium">Delivery reported for {ads.length === 1 ? 'that ad' : `those ${ads.length} ads`}</h3>
            {bySource.size ? (
              [...bySource.entries()].map(([source, sum]) => (
                <div key={source} className="flex flex-col gap-2">
                  <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-muted)]"><SourceTag source={source} /> {fmtDate(sum.from)} to {fmtDate(sum.to)}, all days on file</p>
                  <dl className={GRID4}>
                    <Figure label="Spend" value={fmtMoney(sum.spend, client?.currency)} note="As the platform reported it" />
                    <Figure label="Impressions" value={fmtCount(sum.impressions)} />
                    <Figure label="Clicks" value={fmtCount(sum.clicks)} />
                    <Figure label="Click-through rate" value={fmtRate(div(sum.clicks, sum.impressions))} note="Clicks as a share of impressions" />
                  </dl>
                </div>
              ))
            ) : (
              <p className="text-sm text-[var(--color-muted)]">No figures are on file for {ads.length === 1 ? 'this ad' : 'these ads'}. Nothing is estimated in their place.</p>
            )}
            {bySource.size ? <p className="text-xs text-[var(--color-muted)]">Platform delivery only. Enquiries and bookings are counted from the CRM on the campaign and client pages, not here, and nothing on this page says the asset caused them.</p> : null}
          </div>
        ) : null}
      </Panel>

      <Panel title="Experiments">
        {experiments.length ? (
          <ul className="flex flex-col gap-2 text-sm">
            {experiments.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2">
                <Link href={hrefFor('experiment', e.id)} className={LINK}>{e.title}</Link>
                <StatusTag status={e.status} />
                <Tag>{e.design === 'controlled' ? 'Controlled test' : 'Observational'}</Tag>
                <span className="text-xs text-[var(--color-muted)]">as {variants.filter((v) => v.experiment_id === e.id).map((v) => `${v.label}${v.is_control ? ' (control)' : ''}`).join(', ')}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">
            This asset is not a variant in any experiment.
            {client && concept ? <> <Link href={`/marketing/testing?new=1&client=${client.code}&concept=${concept.id}`} className={LINK}>Plan one for its concept</Link>.</> : null}
          </p>
        )}
      </Panel>

      <Panel id="comments" title="Comments">
        <Comments comments={comments} nameOf={nameOf} action={commentOnAsset} entityId={asset.id} canWrite={canEdit} />
      </Panel>
      {media === null && asset.storage_path ? <p className="text-xs text-[var(--color-muted)]">This file&apos;s type is not one the library previews.</p> : null}
    </div>
  )
}
