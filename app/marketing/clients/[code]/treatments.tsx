import Link from 'next/link'
import { BUTTON_PRIMARY, BUTTON_SMALL, Caveat, Empty, Fact, Field, GRID2, INPUT, LINK, Panel, StatusTag, TEXTAREA, Tag } from '@/components/marketing/ui'
import { fmtMoney } from '@/lib/marketing/metrics'
import { KEEPABLE_FIELDS, diffPlaybooks, list, loadPlaybookVersion, type Db, type PlaybookDiff } from '@/lib/marketing/service'
import type { Client, ClientTreatment, Playbook, Treatment } from '@/lib/marketing/types'
import { acceptUpdate, addTreatment, saveClientTreatment } from '../actions'

/**
 * The treatments marketed for this client. Each stands on one published
 * version of its master playbook. A newer version is shown as a difference to
 * read and accept, never applied silently.
 */
export async function TreatmentsTab({ db, client, writable }: { db: Db; client: Client; writable: boolean }) {
  const [cts, treatments, playbooks] = await Promise.all([
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', client.id).order('priority'), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false).order('sort'), 'treatments'),
    list<Playbook>(db.from('mkt_playbooks').select('*'), 'playbooks'),
  ])
  const rows = await Promise.all(cts.map(async (ct) => {
    const playbook = playbooks.find((p) => p.id === ct.playbook_id) ?? null
    let diff: PlaybookDiff | null = null
    let diffMissing = false
    // Concepts whose wording changed between the client's version and the latest: the client may keep its current wording for these.
    let keepable: { id: string; code: string; title: string; fields: string[] }[] = []
    if (playbook && playbook.published_version > ct.playbook_version) {
      const [from, to] = await Promise.all([loadPlaybookVersion(db, playbook.id, ct.playbook_version), loadPlaybookVersion(db, playbook.id, playbook.published_version)])
      if (to) {
        diff = diffPlaybooks(from, to)
        keepable = from ? diff.changed.filter((x) => x.type === 'concept').flatMap((x) => {
          const fields = x.fields.filter((f) => (KEEPABLE_FIELDS as readonly string[]).includes(f))
          const concept = to.concepts.find((c) => c.code === x.code)
          return fields.length && concept && from.concepts.some((c) => c.id === concept.id) ? [{ id: concept.id, code: x.code, title: x.title, fields }] : []
        }) : []
      } else diffMissing = true
    }
    return { ct, playbook, diff, diffMissing, keepable, treatment: treatments.find((t) => t.id === ct.treatment_id) ?? null }
  }))
  const unassigned = treatments.filter((t) => !cts.some((ct) => ct.treatment_id === t.id))

  return (
    <div className="flex flex-col gap-4">
      {rows.length === 0 ? (
        <Empty>No treatment is assigned. A treatment gives this client its master playbook: angles, concepts, hooks and offer templates. Add one below.</Empty>
      ) : rows.map(({ ct, playbook, diff, diffMissing, keepable, treatment }) => (
        <Panel
          key={ct.id}
          title={treatment?.name ?? 'Archived treatment'}
          note={playbook ? `Playbook: ${playbook.title}` : 'This treatment has no playbook, so nothing is inherited.'}
          actions={<><StatusTag status={ct.status} />{treatment ? <Link href={`/marketing/playbooks/${treatment.code}`} className={BUTTON_SMALL}>Open playbook</Link> : null}</>}
        >
          <dl className={GRID2}>
            <Fact label="Playbook version pinned">{playbook ? `v${ct.playbook_version}` : ''}</Fact>
            <Fact label="Latest published version">{playbook ? `v${playbook.published_version}` : ''}</Fact>
            <Fact label="Priority">{String(ct.priority)}</Fact>
            <Fact label="Monthly budget for this treatment">{ct.monthly_budget === null ? '' : fmtMoney(ct.monthly_budget, client.currency)}</Fact>
            <Fact label="Objectives">{ct.objectives}</Fact>
            <Fact label="Landing URL">{ct.landing_url}</Fact>
          </dl>

          {playbook && playbook.published_version > ct.playbook_version ? (
            <div className="mt-4 flex flex-col gap-3 rounded border border-amber-300 bg-amber-50/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">Playbook update available: v{ct.playbook_version} → v{playbook.published_version}</p>
                {writable ? (
                  <form action={acceptUpdate} id={`accept-${ct.id}`}>
                    <input type="hidden" name="code" value={client.code} />
                    <input type="hidden" name="ct" value={ct.id} />
                    <button type="submit" className={BUTTON_PRIMARY}>Accept update</button>
                  </form>
                ) : null}
              </div>
              {writable && keepable.length ? (
                <fieldset className="flex flex-col gap-1.5 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3 text-sm">
                  <legend className="px-1 text-xs font-medium text-[var(--color-muted)]">Keep this client&apos;s current wording for (optional)</legend>
                  {keepable.map((k) => (
                    <label key={k.id} className="flex flex-wrap items-baseline gap-2">
                      <input type="checkbox" name="keep" value={k.id} form={`accept-${ct.id}`} />
                      <span className="font-medium">{k.code}</span> <span className="min-w-0 break-words">{k.title}</span>
                      <span className="text-xs text-[var(--color-muted)]">({k.fields.map((f) => f.replaceAll('_', ' ')).join(', ')} changed)</span>
                    </label>
                  ))}
                  <p className="text-[11px] leading-4 text-[var(--color-muted)]">For a ticked concept, the v{ct.playbook_version} wording of each changed field is saved as this client&apos;s own wording when you accept, so its briefs read as they do today. Wording the client already changed is kept as it is. Added and removed concepts cannot be kept.</p>
                </fieldset>
              ) : null}
              <p className="text-xs text-[var(--color-muted)]">Accepting moves this client to the newer version for work made from now on. Existing briefs and experiments keep the version they were made on. Client overrides are kept.</p>
              {diffMissing ? <Caveat>The snapshot of the newer version could not be read, so the difference cannot be shown.</Caveat> : null}
              {diff ? <Diff diff={diff} /> : null}
            </div>
          ) : playbook ? (
            <p className="mt-3 text-xs text-[var(--color-muted)]">On the latest published version.</p>
          ) : null}

          {writable ? (
            <details className="mt-4 border-t border-[var(--color-line)] pt-3">
              <summary className={`cursor-pointer text-sm ${LINK}`}>Edit priority, status, budget, objectives and landing URL</summary>
              <form action={saveClientTreatment} className="mt-3 flex flex-col gap-3">
                <input type="hidden" name="code" value={client.code} />
                <input type="hidden" name="ct" value={ct.id} />
                <div className={GRID2}>
                  <Field label="Priority" hint="1 comes first.">
                    <input name="priority" type="number" min={1} max={999} required defaultValue={ct.priority} className={INPUT} />
                  </Field>
                  <Field label="Status" hint="Archived treatments leave the coverage matrix. Their records are kept.">
                    <select name="status" defaultValue={ct.status} className={INPUT}>
                      <option value="planning">Planning</option>
                      <option value="active">Active</option>
                      <option value="paused">Paused</option>
                      <option value="archived">Archived</option>
                    </select>
                  </Field>
                  <Field label={`Monthly budget (${client.currency})`}>
                    <input name="monthly_budget" inputMode="decimal" defaultValue={ct.monthly_budget ?? ''} className={INPUT} />
                  </Field>
                  <Field label="Landing URL">
                    <input name="landing_url" type="url" placeholder="https://" defaultValue={ct.landing_url ?? ''} className={INPUT} />
                  </Field>
                  <Field label="Objectives" wide>
                    <textarea name="objectives" defaultValue={ct.objectives} className={TEXTAREA} />
                  </Field>
                </div>
                <div><button type="submit" className={BUTTON_PRIMARY}>Save</button></div>
              </form>
            </details>
          ) : null}
        </Panel>
      ))}

      {writable ? (
        <Panel title="Add another treatment" note="Assigning pins the playbook's current published version and creates the onboarding tasks for it. Nothing is copied.">
          {unassigned.length === 0 ? (
            <p className="text-sm text-[var(--color-muted)]">Every treatment in the library is already assigned to this client.</p>
          ) : (
            <form action={addTreatment} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="client_id" value={client.id} />
              <input type="hidden" name="code" value={client.code} />
              <Field label="Treatment">
                <select name="treatment_id" required className={INPUT}>
                  {unassigned.map((t) => {
                    const playbook = playbooks.find((p) => p.treatment_id === t.id)
                    return <option key={t.id} value={t.id}>{t.name}{playbook ? ` (${playbook.maturity} playbook)` : ' (no playbook yet)'}</option>
                  })}
                </select>
              </Field>
              <button type="submit" className={BUTTON_PRIMARY}>Add treatment</button>
            </form>
          )}
        </Panel>
      ) : null}
    </div>
  )
}

function Diff({ diff }: { diff: PlaybookDiff }) {
  const total = diff.added.length + diff.removed.length + diff.changed.length
  if (!total) return <p className="text-sm text-[var(--color-muted)]">The two versions hold the same content.</p>
  const Row = ({ tone, word, type, code, title, extra }: { tone: 'good' | 'stop' | 'info'; word: string; type: string; code: string; title: string; extra?: string }) => (
    <li className="flex flex-wrap items-baseline gap-1.5">
      <Tag tone={tone}>{word}</Tag>
      <span className="text-xs text-[var(--color-muted)]">{type}</span>
      <span className="font-medium">{code}</span>
      <span className="min-w-0 break-words">{title}</span>
      {extra ? <span className="text-xs text-[var(--color-muted)]">({extra})</span> : null}
    </li>
  )
  return (
    <details open={total <= 12}>
      <summary className="cursor-pointer text-sm">What changed: {diff.added.length} added, {diff.changed.length} changed, {diff.removed.length} removed</summary>
      <ul className="mt-2 flex flex-col gap-1.5 text-sm">
        {diff.added.map((x) => <Row key={`a-${x.type}-${x.code}`} tone="good" word="Added" {...x} />)}
        {diff.changed.map((x) => <Row key={`c-${x.type}-${x.code}`} tone="info" word="Changed" type={x.type} code={x.code} title={x.title} extra={x.fields.map((f) => f.replaceAll('_', ' ')).join(', ')} />)}
        {diff.removed.map((x) => <Row key={`r-${x.type}-${x.code}`} tone="stop" word="Removed" {...x} />)}
      </ul>
    </details>
  )
}
