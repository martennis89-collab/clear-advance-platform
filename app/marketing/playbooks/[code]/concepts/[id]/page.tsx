import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArchiveButton, AwarenessChecks, Checks, FormatChecks, RequireChecks, ReviewButton, awarenessText } from '@/components/marketing/strategy-forms'
import {
  BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, ReviewTag, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { scanCopy } from '@/lib/marketing/brief'
import { hrefFor } from '@/lib/marketing/links'
import { list, must } from '@/lib/marketing/service'
import type { Angle, Concept, ConceptAngle, Hook, Playbook, PlaybookItem, Treatment } from '@/lib/marketing/types'
import { ConceptClassification } from '@/components/marketing/classification'
import { addHook, linkAngle, saveClassification, saveConcept, saveHook, setPrimaryAngle, unlinkAngle } from '../../../actions'

export const dynamic = 'force-dynamic'

const MUTED = 'text-[var(--color-muted)]'
const ORIGIN: Record<Concept['origin'], string> = { starter: 'Starter library', team: 'Written by the team', research: 'From research', ai_draft: 'AI draft', import: 'Imported' }

export default async function ConceptPage({ params, searchParams }: { params: Promise<{ code: string; id: string }>; searchParams: Promise<{ error?: string; ok?: string }> }) {
  const [{ db, can }, { code: rawCode, id }, q] = await Promise.all([requireMarketing(), params, searchParams])
  const code = decodeURIComponent(rawCode).toUpperCase()
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[A-Z0-9]{2,6}$/.test(code)) notFound()

  const [treatment, concept] = await Promise.all([
    must(db.from('mkt_treatments').select('*').eq('code', code).maybeSingle(), 'treatment') as Promise<Treatment | null>,
    must(db.from('mkt_concepts').select('*').eq('id', id).maybeSingle(), 'concept') as Promise<Concept | null>,
  ])
  if (!treatment || !concept) notFound()
  const playbook = (await must(db.from('mkt_playbooks').select('*').eq('id', concept.playbook_id).maybeSingle(), 'playbook')) as unknown as Playbook | null
  // The URL names the treatment; a concept of another treatment's playbook is not at this address.
  if (!playbook || playbook.treatment_id !== treatment.id) notFound()

  const [angles, links, hooks, items, briefs, assets, ads, experiments] = await Promise.all([
    list<Angle>(db.from('mkt_angles').select('*').eq('playbook_id', playbook.id).order('priority'), 'angles'),
    list<ConceptAngle>(db.from('mkt_concept_angles').select('*').eq('concept_id', id), 'concept angles'),
    list<Hook>(db.from('mkt_hooks').select('*').eq('concept_id', id).order('short_code'), 'hooks'),
    list<PlaybookItem>(db.from('mkt_playbook_items').select('*').eq('playbook_id', playbook.id).order('sort'), 'items'),
    list<{ id: string; client_id: string; code: string; status: string }>(db.from('mkt_briefs').select('id, client_id, code, status').eq('concept_id', id).order('created_at', { ascending: false }), 'briefs'),
    list<{ id: string; client_id: string | null; title: string; status: string }>(db.from('mkt_assets').select('id, client_id, title, status').eq('concept_id', id).order('created_at', { ascending: false }), 'assets'),
    list<{ id: string; client_id: string; campaign_id: string; name: string; publication_status: string; delivery_status: string }>(db.from('mkt_ads').select('id, client_id, campaign_id, name, publication_status, delivery_status').eq('concept_id', id).order('created_at', { ascending: false }), 'ads'),
    list<{ id: string; client_id: string; title: string; status: string }>(db.from('mkt_experiments').select('id, client_id, title, status').eq('concept_id', id).order('created_at', { ascending: false }), 'experiments'),
  ])
  const clientIds = [...new Set([concept.client_id, ...briefs.map((b) => b.client_id), ...assets.map((a) => a.client_id), ...ads.map((a) => a.client_id), ...experiments.map((e) => e.client_id)].filter((x): x is string => Boolean(x)))]
  const clients = clientIds.length ? await list<{ id: string; code: string; name: string }>(db.from('mkt_clients').select('id, code, name').in('id', clientIds).order('name'), 'clients') : []

  const base = `/marketing/playbooks/${treatment.code}`
  const here = `${base}/concepts/${id}`
  const linked = links.map((l) => ({ link: l, angle: angles.find((a) => a.id === l.angle_id) })).filter((x): x is { link: ConceptAngle; angle: Angle } => Boolean(x.angle)).sort((a, b) => Number(b.link.is_primary) - Number(a.link.is_primary))
  const primary = linked.find((x) => x.link.is_primary)?.angle
  const unlinked = angles.filter((a) => !a.archived && !links.some((l) => l.angle_id === a.id))
  const options = (kind: PlaybookItem['kind']): [string, string][] => items.filter((i) => i.kind === kind && !i.archived).map((i) => [i.code, i.title])
  const owner = clients.find((c) => c.id === concept.client_id)
  // Candidates for "iteration of": master concepts of this playbook that are not themselves iterations.
  const siblings = 'taxonomy' in concept
    ? await list<Pick<Concept, 'id' | 'code' | 'title'>>(db.from('mkt_concepts').select('id, code, title').eq('playbook_id', playbook.id).is('client_id', null).is('iteration_of', null).eq('archived', false).order('code'), 'concepts')
    : []

  // Review hints over everything a patient would read. A flag asks for a second look; it is not a finding.
  const copyFlags = scanCopy([concept.primary_text, concept.headline, concept.cta, concept.idea].filter(Boolean).join('\n'))
  const hookFlags = new Map(hooks.map((h) => [h.id, scanCopy(h.text)]))
  const usage = clients.map((c) => ({
    client: c,
    briefs: briefs.filter((b) => b.client_id === c.id), assets: assets.filter((a) => a.client_id === c.id),
    ads: ads.filter((a) => a.client_id === c.id), experiments: experiments.filter((e) => e.client_id === c.id),
  })).filter((u) => u.briefs.length + u.assets.length + u.ads.length + u.experiments.length > 0)
  const sharedAssets = assets.filter((a) => !a.client_id)

  return (
    <>
      <PageHeader
        title={concept.title}
        crumbs={[['Treatment playbooks', '/marketing/playbooks'], [playbook.title, `${base}?tab=angles`], ...(primary ? [[primary.code, hrefFor('angle', primary.id, primary.code)] as [string, string]] : [])]}
        lead={<><span className={CODE}>{concept.code}</span> · concept · {ORIGIN[concept.origin]}</>}
        actions={
          <>
            {concept.archived ? <Tag>Archived</Tag> : <ReviewTag state={concept.review_state} />}
            {owner ? <Tag tone="info" title="Made in this client's work. Not part of the master library or of published versions.">Client-made · {owner.name}</Tag> : null}
            {can('approve') && !concept.archived ? <ReviewButton kind="concept" id={id} state={concept.review_state} back={here} /> : null}
            {can('write') ? <ArchiveButton kind="concept" id={id} archived={concept.archived} back={here} /> : null}
          </>
        }
      />
      <Notice error={q.error} ok={q.ok} />
      {concept.review_state === 'needs_review' && !concept.archived ? (
        <Caveat>{concept.origin === 'ai_draft' ? 'An AI draft.' : 'Starter content.'} It has not been reviewed and is not validated marketing intelligence. Nothing here is evidence that the concept works.</Caveat>
      ) : null}

      <Panel title="Angles this concept serves" note="A concept can serve several angles without being duplicated. Its code comes from the angle it was created under and never changes.">
        <div className="flex flex-col gap-3">
          {linked.length ? (
            <ul className="flex flex-col gap-2">
              {linked.map(({ link, angle }) => (
                <li key={angle.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className={CODE}>{angle.code}</span>
                  <Link href={hrefFor('angle', angle.id, angle.code)} className={LINK}>{angle.title}</Link>
                  {link.is_primary ? <Tag tone="info">Primary</Tag> : null}
                  {angle.archived ? <Tag>Archived</Tag> : null}
                  {can('write') && !link.is_primary ? (
                    <>
                      <form action={setPrimaryAngle}>
                        <input type="hidden" name="concept_id" value={id} /><input type="hidden" name="angle_id" value={angle.id} /><input type="hidden" name="back" value={here} />
                        <button type="submit" className={BUTTON_SMALL}>Make primary</button>
                      </form>
                      <form action={unlinkAngle}>
                        <input type="hidden" name="concept_id" value={id} /><input type="hidden" name="angle_id" value={angle.id} /><input type="hidden" name="back" value={here} />
                        <button type="submit" className={BUTTON_DANGER}>Remove</button>
                      </form>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : <p className={`text-sm ${MUTED}`}>Not linked to any angle. Link one so the concept appears in the playbook.</p>}
          {can('write') && unlinked.length ? (
            <form action={linkAngle} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="concept_id" value={id} /><input type="hidden" name="back" value={here} />
              <Field label="Also serves">
                <select name="angle_id" required defaultValue="" className={INPUT}>
                  <option value="" disabled>Choose an angle…</option>
                  {unlinked.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.title}</option>)}
                </select>
              </Field>
              <button type="submit" className={BUTTON}>Link angle</button>
            </form>
          ) : null}
        </div>
      </Panel>

      {copyFlags.length ? (
        <Caveat>
          Wording to look at again before this is used: {copyFlags.join('; ')}. These are prompts for the reviewer from a simple word check, not findings of fault and not a compliance review.
        </Caveat>
      ) : null}

      {'taxonomy' in concept ? (
        <Panel title="Creative-diversity classification" note="How this concept is classified, so that distinct ideas can be told from variations of one.">
          <div className="p-4">
            <ConceptClassification
              concept={concept} primaryAngle={primary ?? null} siblings={siblings} action={saveClassification} back={here} canWrite={can('write')}
              items={{ motivation: new Map(options('motivation')), objection: new Map(options('objection')) }}
            />
          </div>
        </Panel>
      ) : null}

      <Panel title="Concept">
        <form action={saveConcept} className="flex flex-col gap-4">
          <input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={here} />
          <fieldset disabled={!can('write')} className="flex min-w-0 flex-col gap-4">
            <div className={GRID2}>
              <Field label="Title" wide><input name="title" required defaultValue={concept.title} className={INPUT} /></Field>
              <Field label="Idea" hint="The creative idea in two or three sentences."><textarea name="idea" defaultValue={concept.idea} className={`${TEXTAREA} min-h-28`} /></Field>
              <Field label="Visual" hint="What is seen."><textarea name="visual" defaultValue={concept.visual} className={`${TEXTAREA} min-h-28`} /></Field>
              <Field label="Primary text" hint="Advertising copy, in natural Bulgarian."><textarea name="primary_text" lang="bg" defaultValue={concept.primary_text ?? ''} className={`${TEXTAREA} min-h-28`} /></Field>
              <div className="flex flex-col gap-3">
                <Field label="Headline"><input name="headline" lang="bg" defaultValue={concept.headline ?? ''} className={INPUT} /></Field>
                <Field label="Call to action"><input name="cta" lang="bg" defaultValue={concept.cta ?? ''} className={INPUT} /></Field>
              </div>
              <Field label="Hypothesis" hint="What we expect and why. A hypothesis, until an experiment says otherwise."><textarea name="hypothesis" defaultValue={concept.hypothesis ?? ''} className={TEXTAREA} /></Field>
              <Field label="Restrictions" hint="What must not be said or shown."><textarea name="restrictions" defaultValue={concept.restrictions ?? ''} className={TEXTAREA} /></Field>
              <Field label="Landing page" hint="What the page the ad leads to must say or do."><textarea name="landing" defaultValue={concept.landing ?? ''} className={TEXTAREA} /></Field>
              <Field label="Production notes"><textarea name="production" defaultValue={concept.production ?? ''} className={TEXTAREA} /></Field>
            </div>
            <FormatChecks selected={concept.formats} />
            <AwarenessChecks selected={concept.awareness} />
            <Checks legend="Personas" name="personas" options={options('persona')} selected={concept.personas} />
            <Checks legend="Motivations" name="motivations" options={options('motivation')} selected={concept.motivations} />
            <Checks legend="Objections answered" name="objections" options={options('objection')} selected={concept.objections} />
            <RequireChecks selected={concept.requires} />
            <p className={`text-xs ${MUTED}`}>
              Personas, motivations and objections come from <Link href={`${base}?tab=audience`} className={LINK}>this playbook&apos;s audience</Link>; add one there to choose it here.
            </p>
          </fieldset>
          {can('write') ? <div><button type="submit" className={BUTTON_PRIMARY}>Save concept</button></div> : null}
        </form>
      </Panel>

      <Panel title="Hooks" id="hooks" note="The opening message. One concept, several hooks; each has its own short code and review state.">
        <div className="flex flex-col gap-3">
          {hooks.length ? hooks.map((hook) => {
            const flags = hookFlags.get(hook.id) ?? []
            return (
              <div key={hook.id} id={hook.short_code} className="scroll-mt-4 rounded border border-[var(--color-line)] p-3">
                <div className="flex flex-wrap items-baseline gap-2 text-sm">
                  <span className={CODE}>{concept.code}-{hook.short_code}</span>
                  <span lang={hook.language} className={`min-w-0 flex-1 break-words ${hook.archived ? MUTED : ''}`}>{hook.text}</span>
                  {hook.archived ? <Tag>Archived</Tag> : <ReviewTag state={hook.review_state} />}
                </div>
                <p className={`mt-1 text-xs ${MUTED}`}>Awareness: {awarenessText(hook.awareness) || '—'} · {ORIGIN[hook.origin]}{flags.length ? ` · Look again: ${flags.join('; ')}` : ''}</p>
                {can('write') ? (
                  <div className="mt-2 flex flex-wrap items-start gap-2">
                    {can('approve') && !hook.archived ? <ReviewButton kind="hook" id={hook.id} state={hook.review_state} back={`${here}#${hook.short_code}`} /> : null}
                    <ArchiveButton kind="hook" id={hook.id} archived={hook.archived} back={`${here}#${hook.short_code}`} />
                    <details className="w-full rounded border border-[var(--color-line)]">
                      <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Edit hook</summary>
                      <form action={saveHook} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-3">
                        <input type="hidden" name="id" value={hook.id} /><input type="hidden" name="back" value={`${here}#${hook.short_code}`} />
                        <Field label="Hook"><textarea name="text" required lang={hook.language} defaultValue={hook.text} className={TEXTAREA} /></Field>
                        <Field label="Language"><select name="language" defaultValue={hook.language} className={`${INPUT} max-w-40`}><option value="bg">Bulgarian</option><option value="en">English</option></select></Field>
                        <AwarenessChecks selected={hook.awareness} />
                        <div><button type="submit" className={BUTTON}>Save hook</button></div>
                      </form>
                    </details>
                  </div>
                ) : null}
              </div>
            )
          }) : <p className={`text-sm ${MUTED}`}>No hooks yet. A brief needs one; add the first below.</p>}

          {can('write') && !concept.archived ? (
            <details className="rounded border border-dashed border-[var(--color-line)]" open={!hooks.length}>
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Add a hook</summary>
              <form action={addHook} className="flex flex-col gap-3 border-t border-[var(--color-line)] p-3">
                <input type="hidden" name="concept_id" value={id} /><input type="hidden" name="back" value={`${here}#hooks`} />
                <Field label="Hook" hint="The first line or first seconds, in natural Bulgarian."><textarea name="text" required lang="bg" className={TEXTAREA} /></Field>
                <Field label="Language"><select name="language" defaultValue="bg" className={`${INPUT} max-w-40`}><option value="bg">Bulgarian</option><option value="en">English</option></select></Field>
                <AwarenessChecks selected={[]} />
                <p className={`text-xs ${MUTED}`}>With no level ticked, the hook takes the concept&apos;s awareness levels.</p>
                <div><button type="submit" className={BUTTON}>Add hook</button></div>
              </form>
            </details>
          ) : null}
        </div>
      </Panel>

      <Panel title="Where it is used" note="Briefs, assets, ads and experiments that point at this concept, by client. Counts of records, not results.">
        {usage.length || sharedAssets.length ? (
          <div className="flex flex-col gap-3">
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead><tr><th className={TH}>Client</th><th className={TH}>Briefs</th><th className={TH}>Assets</th><th className={TH}>Ads</th><th className={TH}>Of which delivering</th><th className={TH}>Experiments</th></tr></thead>
                <tbody>
                  {usage.map((u) => (
                    <tr key={u.client.id}>
                      <td className={TD}><Link href={`/marketing/clients/${u.client.code}`} className={LINK}>{u.client.name}</Link></td>
                      <td className={`${TD} tabular-nums`}>{u.briefs.length}</td>
                      <td className={`${TD} tabular-nums`}>{u.assets.length}</td>
                      <td className={`${TD} tabular-nums`}>{u.ads.length}</td>
                      <td className={`${TD} tabular-nums`}>{u.ads.filter((a) => a.delivery_status === 'delivering').length}</td>
                      <td className={`${TD} tabular-nums`}>{u.experiments.length}</td>
                    </tr>
                  ))}
                  {sharedAssets.length ? (
                    <tr><td className={`${TD} ${MUTED}`}>No client (shared)</td><td className={TD}>—</td><td className={`${TD} tabular-nums`}>{sharedAssets.length}</td><td className={TD}>—</td><td className={TD}>—</td><td className={TD}>—</td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <details className="rounded border border-[var(--color-line)]">
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Show the records</summary>
              <div className={`border-t border-[var(--color-line)] p-3 ${GRID2}`}>
                <RecordList title="Briefs" rows={briefs.map((b) => ({ id: b.id, href: hrefFor('brief', b.id), label: b.code, status: b.status }))} />
                <RecordList title="Assets" rows={assets.map((a) => ({ id: a.id, href: hrefFor('asset', a.id), label: a.title, status: a.status }))} />
                <RecordList title="Ads" rows={ads.map((a) => ({ id: a.id, href: hrefFor('ad', a.id, a.campaign_id), label: a.name, status: a.delivery_status === 'delivering' ? 'delivering' : a.publication_status }))} />
                <RecordList title="Experiments" rows={experiments.map((e) => ({ id: e.id, href: hrefFor('experiment', e.id), label: e.title, status: e.status }))} />
              </div>
            </details>
          </div>
        ) : (
          <p className={`text-sm ${MUTED}`}>Not used yet. A concept is put to work by writing a brief for a client in the <Link href="/marketing/studio" className={LINK}>creative studio</Link>.</p>
        )}
      </Panel>
    </>
  )
}

function RecordList({ title, rows }: { title: string; rows: { id: string; href: string; label: string; status: string }[] }) {
  return (
    <div>
      <p className={`mb-1 text-xs font-medium ${MUTED}`}>{title} ({rows.length})</p>
      {rows.length ? (
        <ul className="flex flex-col gap-1 text-sm">
          {rows.slice(0, 25).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2"><Link href={r.href} className={`${LINK} min-w-0 break-all`}>{r.label}</Link><StatusTag status={r.status} /></li>
          ))}
          {rows.length > 25 ? <li className={`text-xs ${MUTED}`}>and {rows.length - 25} more</li> : null}
        </ul>
      ) : <p className={`text-sm ${MUTED}`}>None.</p>}
    </div>
  )
}
