import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AssetUploader } from '@/components/marketing/library-uploader'
import { CopyButton } from '@/components/marketing/studio-copy'
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Empty, Fact, GRID4, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { BRIEF_SECTIONS, scanCopy } from '@/lib/marketing/brief'
import { hrefFor } from '@/lib/marketing/links'
import { list, must } from '@/lib/marketing/service'
import { FORMATS, type Angle, type Asset, type Brief, type Client, type ClientTreatment, type Concept, type Hook, type Offer, type Treatment } from '@/lib/marketing/types'
import { ASSET_SOURCES } from '../../library/rules'
import { approveBrief, archiveBrief, checkHiggsfieldJob, commentOnBrief, generateWithHiggsfield, returnBriefToDraft, saveBriefAction, sendBriefForReview } from '../actions'
import { generationProviderFromEnv, type GenerationJobRow } from '@/lib/marketing/integrations/higgsfield'
import { Comments, namesOf, type CommentRow } from '../people'

export const dynamic = 'force-dynamic'

interface Version { version: number; snapshot: { content?: Record<string, string>; prompt?: string }; note: string | null; created_by: string | null; created_at: string }

// Sections a person reads at a glance get a short box; the ones written in paragraphs get room.
const LONG = new Set(['concept', 'persona', 'objection', 'offer', 'visual', 'brand', 'approved_claims', 'prohibited_claims', 'assets', 'copy', 'production', 'hypothesis', 'success'])

/**
 * One brief: what it says, how it got there, the prompt it produces and the
 * files made from it. The brief is the record; the generator is somewhere
 * else, and the page says so rather than pretending to a connection.
 */
export default async function BriefPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ compare?: string; error?: string; ok?: string }> }) {
  const { id } = await params
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()

  const brief = (await must(db.from('mkt_briefs').select('*').eq('id', id).maybeSingle(), 'brief')) as unknown as Brief | null
  if (!brief) notFound()

  const one = async <T,>(table: string, key: string | null): Promise<T | null> => (key ? ((await must(db.from(table).select('*').eq('id', key).maybeSingle(), table)) as unknown as T | null) : null)
  const [client, ct, concept, angle, hook, offer, versions, assets, comments] = await Promise.all([
    one<Client>('mkt_clients', brief.client_id),
    one<ClientTreatment>('mkt_client_treatments', brief.client_treatment_id),
    one<Concept>('mkt_concepts', brief.concept_id),
    one<Angle>('mkt_angles', brief.angle_id),
    one<Hook>('mkt_hooks', brief.hook_id),
    one<Offer>('mkt_offers', brief.offer_id),
    list<Version>(db.from('mkt_versions').select('version, snapshot, note, created_by, created_at').eq('entity_type', 'brief').eq('entity_id', brief.id).order('version', { ascending: false }), 'versions'),
    list<Asset>(db.from('mkt_assets').select('*').eq('brief_id', brief.id).order('version', { ascending: false }), 'assets'),
    list<CommentRow>(db.from('mkt_comments').select('id, body, author_id, created_at').eq('entity_type', 'brief').eq('entity_id', brief.id).order('created_at'), 'comments'),
  ])
  const treatment = await one<Treatment>('mkt_treatments', ct?.treatment_id ?? null)
  // Generation through the Higgsfield API, when configured. Only whether it is configured is read here; no credential reaches the page.
  const higgsfield = generationProviderFromEnv()
  const generationReady = Boolean(higgsfield.provider)
  const videoBrief = ['video_9x16', 'doctor_video', 'ugc_video', 'animated_type', 'clinic_footage'].includes(brief.format)
  const { data: jobData } = await db.from('mkt_generation_jobs').select('*').eq('brief_id', brief.id).order('created_at', { ascending: false }).limit(10)
  const jobs = (jobData ?? []) as GenerationJobRow[]
  // The playbook's human sign-offs, recorded on the review queue; the brief says when they are missing because its copy comes from that playbook.
  const playbookSections = ((ct?.playbook_id ? await one<{ sections: Record<string, string> }>('mkt_playbooks', ct.playbook_id) : null)?.sections ?? {}) as Record<string, string>
  const held = brief.content.held === 'yes'
  const nameOf = await namesOf(db, [brief.created_by, brief.approved_by, ...versions.map((v) => v.created_by), ...comments.map((c) => c.author_id)], session.id)

  const here = `/marketing/studio/${brief.id}`
  const editable = can('write') && brief.status !== 'archived'
  const flags = scanCopy([brief.content.hook, brief.content.core_message, brief.content.copy, brief.content.cta].filter(Boolean).join('\n'))
  const compareTo = Number(q.compare)
  const older = Number.isInteger(compareTo) ? versions.find((v) => v.version === compareTo && v.version !== brief.version) : undefined
  const changed = older
    ? BRIEF_SECTIONS.filter(([key]) => (older.snapshot.content?.[key] ?? '') !== (brief.content[key] ?? ''))
    : []
  const promptChanged = older ? (older.snapshot.prompt ?? '') !== brief.prompt : false
  const newerOfferExists = offer && brief.offer_version !== null && offer.version !== brief.offer_version
  const newerPlaybookExists = ct && brief.playbook_version !== null && ct.playbook_version !== brief.playbook_version

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={brief.title}
        crumbs={[['Marketing OS', '/marketing'], ['Creative Studio', '/marketing/studio']]}
        lead={<span className="flex flex-wrap items-center gap-2"><span className={`${CODE} break-all`}>{brief.code}</span><StatusTag status={brief.status} /><Tag>v{brief.version}</Tag></span>}
        actions={
          <>
            {client && concept ? <Link href={`/marketing/testing?new=1&client=${client.code}&concept=${concept.id}`} className={BUTTON}>Plan an experiment</Link> : null}
            {can('write') && brief.status === 'draft' ? (
              <form action={sendBriefForReview}><input type="hidden" name="id" value={brief.id} /><button type="submit" className={BUTTON_PRIMARY}>Send for review</button></form>
            ) : null}
            {can('approve') && (brief.status === 'in_review' || brief.status === 'draft') ? (
              <form action={approveBrief}><input type="hidden" name="id" value={brief.id} /><button type="submit" className={brief.status === 'in_review' ? BUTTON_PRIMARY : BUTTON}>Approve</button></form>
            ) : null}
            {can('write') && (brief.status === 'in_review' || brief.status === 'approved' || brief.status === 'archived') ? (
              <form action={returnBriefToDraft}><input type="hidden" name="id" value={brief.id} /><button type="submit" className={BUTTON}>{brief.status === 'archived' ? 'Restore as draft' : 'Return to draft'}</button></form>
            ) : null}
            {can('write') && brief.status !== 'archived' ? (
              <form action={archiveBrief}><input type="hidden" name="id" value={brief.id} /><button type="submit" className={`${BUTTON_DANGER} px-3 py-1.5 text-sm`}>Archive</button></form>
            ) : null}
          </>
        }
      />
      <Notice error={q.error} ok={q.ok} />
      {held ? (
        <p role="alert" className="rounded border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900">
          This brief was written while its concept was held for this client{(brief.content.prohibited_claims ?? '').startsWith('HELD:') ? `: ${(brief.content.prohibited_claims ?? '').split('\n')[0].slice(6)}` : '.'} It cannot be approved until the fact is verified on the client&apos;s Profile tab or a person decides applicability, with a reason, on the client&apos;s Matrix tab.
        </p>
      ) : null}
      <p className="flex flex-wrap gap-2 text-xs">
        {playbookSections._language_reviewed_by ? <Tag tone="good">Bulgarian copy read by {playbookSections._language_reviewed_by}{playbookSections._language_reviewed_on ? `, ${fmtDate(playbookSections._language_reviewed_on)}` : ''}</Tag> : <Tag tone="wait">Bulgarian copy: not yet reviewed by a native speaker</Tag>}
        {playbookSections._clinical_reviewed_by ? <Tag tone="good">Clinical review by {playbookSections._clinical_reviewed_by}{playbookSections._clinical_reviewed_on ? `, ${fmtDate(playbookSections._clinical_reviewed_on)}` : ''}</Tag> : <Tag tone="wait">Clinical review: not recorded</Tag>}
      </p>

      <Panel>
        <dl className={GRID4}>
          <Fact label="Client">{client ? <Link href={hrefFor('client', client.id, client.code)} className={LINK}>{client.name}</Link> : null}</Fact>
          <Fact label="Treatment">{treatment ? <Link href={hrefFor('playbook', treatment.id, treatment.code)} className={LINK}>{treatment.name}</Link> : null}</Fact>
          <Fact label="Angle">{angle ? <Link href={hrefFor('angle', angle.id, angle.code)} className={LINK}>{angle.code} — {angle.title}</Link> : null}</Fact>
          <Fact label="Concept">{concept ? <Link href={hrefFor('concept', concept.id, concept.code)} className={LINK}>{concept.code} — {concept.title}</Link> : null}</Fact>
          <Fact label="Hook">{hook && concept ? <Link href={hrefFor('concept', concept.id, concept.code)} className={LINK}>{hook.short_code} — {hook.text}</Link> : brief.content.hook ? `Custom: ${brief.content.hook}` : null}</Fact>
          <Fact label="Format">{FORMATS[brief.format]?.label ?? brief.format}</Fact>
          <Fact label="Playbook version pinned">
            {brief.playbook_version !== null ? `v${brief.playbook_version}` : null}
            {newerPlaybookExists ? <span className="block text-xs text-[var(--color-muted)]">The client now works from v{ct!.playbook_version}. This brief keeps what it was built from.</span> : null}
          </Fact>
          <Fact label="Offer version pinned">
            {offer ? `${offer.title} — v${brief.offer_version ?? '?'}` : 'No offer'}
            {newerOfferExists ? <span className="block text-xs text-[var(--color-muted)]">The offer is now v{offer!.version} ({offer!.status.replaceAll('_', ' ')}). The brief still carries v{brief.offer_version}.</span> : null}
          </Fact>
          <Fact label="Production prompt">{brief.prompt_code ? `${brief.prompt_code} v${brief.prompt_version}` : 'Built-in production standard'}</Fact>
          <Fact label="Created">{fmtDate(brief.created_at)} · {nameOf(brief.created_by)}</Fact>
          <Fact label="Updated">{fmtWhen(brief.updated_at)}</Fact>
          <Fact label="Approved by">{brief.status === 'approved' ? nameOf(brief.approved_by) : 'Not approved'}</Fact>
        </dl>
      </Panel>

      {flags.length ? (
        <Caveat>
          Wording worth a second look in the hook and copy: {flags.join('; ')}. These are prompts for the reviewer, found by a simple text scan. A flag is not a finding of fault, and no flag is not a clearance.
        </Caveat>
      ) : null}

      {older ? (
        <Panel
          id="compare"
          title={`Version ${older.version} compared with the current version ${brief.version}`}
          note={changed.length || promptChanged ? changed.length ? `${changed.length} section${changed.length === 1 ? ' differs' : 's differ'}${promptChanged ? ', and so does the production prompt' : ''}.` : 'The production prompt differs.' : 'Nothing differs.'}
          actions={<Link href={here} className={BUTTON_SMALL}>Close comparison</Link>}
        >
          {changed.length || promptChanged ? (
            <div className="flex flex-col gap-4">
              {[...changed, ...(promptChanged ? [['__prompt', 'Production prompt'] as [string, string]] : [])].map(([key, label]) => {
                const before = key === '__prompt' ? older.snapshot.prompt ?? '' : older.snapshot.content?.[key] ?? ''
                const after = key === '__prompt' ? brief.prompt : brief.content[key] ?? ''
                return (
                  <div key={key}>
                    <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">{label}</h3>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      <div className="rounded border border-[var(--color-line)] bg-[var(--color-page)] p-2.5">
                        <p className="mb-1 text-[11px] text-[var(--color-muted)]">Version {older.version}</p>
                        <p className="whitespace-pre-wrap break-words text-sm">{before || <span className="text-[var(--color-muted)]">Empty</span>}</p>
                      </div>
                      <div className="rounded border border-[var(--color-line)] p-2.5">
                        <p className="mb-1 text-[11px] text-[var(--color-muted)]">Version {brief.version} (current)</p>
                        <p className="whitespace-pre-wrap break-words text-sm">{after || <span className="text-[var(--color-muted)]">Empty</span>}</p>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-sm text-[var(--color-muted)]">The two versions say the same thing.</p>
          )}
        </Panel>
      ) : null}

      <Panel title="The brief" note="Brand requirements and claims were pulled from the client's configuration when the brief was created. Edit them here only for this brief; change the client's configuration to change every future brief.">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-2">
          {BRIEF_SECTIONS.map(([key, label]) => (
            <div key={key} className={LONG.has(key) ? 'md:col-span-2' : ''}>
              <Fact label={label}>{brief.content[key]}</Fact>
            </div>
          ))}
        </dl>
      </Panel>

      {editable ? (
        <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]" id="edit">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">Edit the brief</summary>
          <form action={saveBriefAction} className="flex flex-col gap-4 border-t border-[var(--color-line)] p-4">
            <input type="hidden" name="id" value={brief.id} />
            <p className="text-xs text-[var(--color-muted)]">
              Saving a change makes version {brief.version + 1}; every earlier version is kept below.
              {brief.status === 'approved' || brief.status === 'in_review' ? ' This brief is ' + (brief.status === 'approved' ? 'approved' : 'in review') + ': an edit returns it to draft, and it has to be reviewed again.' : ''}
            </p>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {BRIEF_SECTIONS.map(([key, label]) => (
                <label key={key} className={`flex flex-col gap-1 ${LONG.has(key) ? 'md:col-span-2' : ''}`}>
                  <span className="text-xs font-medium text-[var(--color-muted)]">{label}</span>
                  <textarea name={`s_${key}`} defaultValue={brief.content[key] ?? ''} rows={LONG.has(key) ? 5 : 2} lang={key === 'hook' || key === 'copy' || key === 'cta' || key === 'core_message' ? 'bg' : undefined} className={`${TEXTAREA} ${LONG.has(key) ? '' : 'min-h-10'}`} />
                </label>
              ))}
            </div>
            <fieldset className="flex flex-col gap-2 rounded border border-[var(--color-line)] p-3">
              <legend className="px-1 text-xs font-medium text-[var(--color-muted)]">Production prompt</legend>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="regenerate" defaultChecked className="mt-0.5" />
                <span>Regenerate the production prompt from the edited brief. <span className="text-[var(--color-muted)]">Untick to keep the prompt text below exactly as you leave it.</span></span>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-[var(--color-muted)]">Prompt text (used only when the box above is unticked)</span>
                <textarea name="prompt" defaultValue={brief.prompt} rows={12} className={`${TEXTAREA} font-mono text-xs`} />
              </label>
              {brief.prompt_code ? <p className="text-[11px] leading-4 text-[var(--color-muted)]">Regenerating uses the built-in production standard, not {brief.prompt_code} v{brief.prompt_version} that this brief was created with.</p> : null}
            </fieldset>
            <div><button type="submit" className={BUTTON_PRIMARY}>Save as version {brief.version + 1}</button></div>
          </form>
        </details>
      ) : null}

      <Panel
        id="prompt"
        title="Production prompt"
        note="The text to hand to a generator or a designer. Assembled from the brief; no model wrote it."
        actions={
          <>
            <CopyButton text={brief.prompt} />
            <a href={`${here}/export?format=md`} className={BUTTON_SMALL}>Download .md</a>
            <a href={`${here}/export?format=txt`} className={BUTTON_SMALL}>Download .txt</a>
          </>
        }
      >
        <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--color-page)] p-3 font-mono text-xs leading-5">{brief.prompt}</pre>
        <p className="mt-2 text-xs text-[var(--color-muted)]">The downloads contain the brief followed by this prompt.</p>
      </Panel>

      <Panel id="higgsfield" title="Produce it in Higgsfield" note={generationReady ? 'Generate through the Higgsfield API, or use the manual workflow.' : 'Higgsfield generation through the API is not configured; this is the manual workflow.'}>
        <div className="flex flex-col gap-4">
          {generationReady ? (
            <div className="flex flex-col gap-3 rounded border border-[var(--color-line)] p-3">
              <h3 className="text-sm font-medium">Generate with Higgsfield</h3>
              {videoBrief ? (
                <p className="text-sm text-[var(--color-muted)]">This brief is for video. Video generation through the API is not offered; use the manual workflow below.</p>
              ) : can('write') && brief.status !== 'archived' ? (
                <form action={generateWithHiggsfield} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="id" value={brief.id} />
                  <button type="submit" className={BUTTON_PRIMARY}>Generate with Higgsfield</button>
                  <span className="text-xs text-[var(--color-muted)]">Sends the production prompt above. Each request spends credits on the Higgsfield API account. The result arrives as a draft for review.</span>
                </form>
              ) : null}
              {jobs.length ? (
                <div className={TABLE_WRAP}>
                  <table className={TABLE}>
                    <thead><tr><th className={TH}>Requested</th><th className={TH}>Model</th><th className={TH}>Status</th><th className={TH}>Result</th></tr></thead>
                    <tbody>
                      {jobs.map((j) => (
                        <tr key={j.id}>
                          <td className={`${TD} whitespace-nowrap`}>{fmtWhen(j.created_at)}</td>
                          <td className={TD}><span className={`${CODE} break-all`}>{j.model}</span></td>
                          <td className={TD}><Tag tone={j.status === 'succeeded' ? 'good' : j.status === 'failed' || j.status === 'cancelled' ? 'stop' : 'wait'}>{j.status}</Tag>{j.error ? <div className="mt-1 text-xs text-[var(--color-muted)]">{j.error}</div> : null}</td>
                          <td className={TD}>
                            {j.asset_id ? <Link href={hrefFor('asset', j.asset_id)} className={LINK}>Open the draft asset</Link>
                              : (j.status === 'queued' || j.status === 'running') && j.external_job_id && can('write') ? (
                                <form action={checkHiggsfieldJob}>
                                  <input type="hidden" name="id" value={brief.id} />
                                  <input type="hidden" name="job_id" value={j.id} />
                                  <button type="submit" className={BUTTON_SMALL}>Check status</button>
                                </form>
                              ) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="text-xs text-[var(--color-muted)]">No generation has been requested from this brief yet.</p>}
            </div>
          ) : null}
          {client?.higgsfield_project_url ? (
            <p><a href={client.higgsfield_project_url} target="_blank" rel="noopener noreferrer" className={BUTTON}>Open the client&apos;s Higgsfield project</a></p>
          ) : (
            <p className="text-sm text-[var(--color-muted)]">
              No Higgsfield project link is saved for {client?.name ?? 'this client'}.
              {client ? <> Add one on the <Link href={hrefFor('client', client.id, client.code)} className={LINK}>client page</Link> to open it from here.</> : null}
            </p>
          )}
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Copy the production prompt above, or download it.</li>
            <li>Open the client&apos;s project in Higgsfield and attach the assets the brief lists (logo, brand colours, real clinic or clinician photography).</li>
            <li>Generate. Note the model you used and the job or generation id Higgsfield shows.</li>
            <li>Download the result you intend to use and register it below. It is recorded as generated, linked to this brief, and named after it.</li>
            <li>Send the asset for review from its page. Nothing generated is used before a person approves it.</li>
          </ol>
          {brief.status !== 'approved' ? <Caveat>This brief is not approved. You can produce from it, but an asset made from an unapproved brief may have to be made again.</Caveat> : null}
          {can('write') && brief.status !== 'archived' && client ? (
            <details className="rounded border border-[var(--color-line)]">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Register the generated asset</summary>
              <div className="border-t border-[var(--color-line)] p-3">
                <AssetUploader
                  back={`${here}#higgsfield`}
                  clients={[{ id: client.id, code: client.code, name: client.name }]}
                  clientId={client.id}
                  lockClient
                  briefId={brief.id}
                  provider="higgsfield"
                  defaults={{ title: brief.title, kind: ['video_9x16', 'doctor_video', 'ugc_video', 'animated_type', 'clinic_footage'].includes(brief.format) ? 'video' : 'image' }}
                  submitLabel="Register the generated asset"
                />
              </div>
            </details>
          ) : null}
        </div>
      </Panel>

      <Panel title="Assets produced from this brief">
        {assets.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Asset</th><th className={TH}>Code</th><th className={TH}>Status</th><th className={TH}>Source</th><th className={TH}>Added</th></tr></thead>
              <tbody>
                {assets.map((a) => (
                  <tr key={a.id}>
                    <td className={TD}><Link href={hrefFor('asset', a.id)} className={LINK}>{a.title}</Link></td>
                    <td className={TD}>{a.code ? <span className={`${CODE} break-all`}>{a.code}</span> : '—'}</td>
                    <td className={TD}><span className="flex flex-wrap gap-1"><StatusTag status={a.status} /><Tag>v{a.version}</Tag></span></td>
                    <td className={TD}>{ASSET_SOURCES[a.source]}{a.provider ? ` · ${a.provider}` : ''}</td>
                    <td className={`${TD} whitespace-nowrap text-[var(--color-muted)]`}>{fmtDate(a.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>Nothing has been produced from this brief yet. Generate it and register the file in the Higgsfield panel above, or upload a file made another way below.</Empty>
        )}
        {/* A designer's own file is an upload, not a generation: it must not be recorded as coming from Higgsfield. */}
        {can('write') && brief.status !== 'archived' && client ? (
          <details id="upload" className="mt-3 rounded border border-[var(--color-line)]">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Upload a file made from this brief</summary>
            <div className="border-t border-[var(--color-line)] p-3">
              <AssetUploader
                back={`${here}#upload`}
                clients={[{ id: client.id, code: client.code, name: client.name }]}
                clientId={client.id}
                lockClient
                briefId={brief.id}
                defaults={{ title: brief.title, kind: ['video_9x16', 'doctor_video', 'ugc_video', 'animated_type', 'clinic_footage'].includes(brief.format) ? 'video' : 'image' }}
                submitLabel="Upload to this brief"
              />
            </div>
          </details>
        ) : null}
      </Panel>

      <Panel id="history" title="Version history" note="Every save is kept. Compare any earlier version with the current one.">
        {versions.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Version</th><th className={TH}>Saved</th><th className={TH}>By</th><th className={TH}><span className="sr-only">Compare</span></th></tr></thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.version}>
                    <td className={`${TD} tabular-nums`}>v{v.version}{v.version === brief.version ? ' (current)' : ''}</td>
                    <td className={`${TD} whitespace-nowrap`}>{fmtWhen(v.created_at)}</td>
                    <td className={TD}>{nameOf(v.created_by)}</td>
                    <td className={TD}>{v.version !== brief.version ? <Link href={`${here}?compare=${v.version}#compare`} aria-current={older?.version === v.version ? 'true' : undefined} className={LINK}>Compare with current</Link> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">No version history was recorded for this brief.</p>
        )}
      </Panel>

      <Panel id="comments" title="Comments">
        <Comments comments={comments} nameOf={nameOf} action={commentOnBrief} entityId={brief.id} canWrite={can('write')} />
      </Panel>
    </div>
  )
}
