import Link from 'next/link'
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, Caveat, Empty, Fact, Field, GRID2, INPUT, LINK, Panel, ReviewTag, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate, fmtWhen } from '@/components/marketing/ui'
import { OFFER_FIELDS, scanCopy } from '@/lib/marketing/brief'
import { list, type Db } from '@/lib/marketing/service'
import type { Client, ClientTreatment, MktPermission, Offer, PlaybookItem, Treatment } from '@/lib/marketing/types'
import { approveOffer, createOffer, retireOffer, saveOffer, sendOfferForReview } from '../actions'
import { SCORE_FIELDS } from '../fields'

interface Version { version: number; snapshot: { title?: string; body?: Record<string, string>; score?: Record<string, number> }; note: string | null; created_at: string }

const total = (score: Record<string, number> | null | undefined): number | null => {
  const values = SCORE_FIELDS.map(([key]) => score?.[key]).filter((n): n is number => typeof n === 'number')
  return values.length === SCORE_FIELDS.length ? values.reduce((a, b) => a + b, 0) : null
}

/**
 * The Offer Builder. An offer is nine answers about what the patient is being
 * asked to do and why they would; every save is a version; only an approved
 * offer is meant for briefs. The score is the team's own reading of the offer,
 * a review aid, and says nothing about how the offer will perform.
 */
export async function OffersTab({ db, client, can, offerId }: { db: Db; client: Client; can: (p: MktPermission) => boolean; offerId?: string }) {
  const [offers, cts, treatments] = await Promise.all([
    list<Offer>(db.from('mkt_offers').select('*').eq('client_id', client.id).order('updated_at', { ascending: false }), 'offers'),
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', client.id).neq('status', 'archived'), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
  ])
  const playbookIds = cts.map((ct) => ct.playbook_id).filter((x): x is string => Boolean(x))
  const templates = playbookIds.length
    ? await list<PlaybookItem>(db.from('mkt_playbook_items').select('*').in('playbook_id', playbookIds).eq('kind', 'offer_template').eq('archived', false).order('sort'), 'templates')
    : []
  const treatmentName = (id: string | null) => treatments.find((t) => t.id === id)?.name ?? null
  const mine = treatments.filter((t) => cts.some((ct) => ct.treatment_id === t.id))
  const selected = offers.find((o) => o.id === offerId) ?? null
  const writable = can('write')

  return (
    <div className="flex flex-col gap-4">
      {selected ? <Editor db={db} client={client} offer={selected} can={can} treatment={treatmentName(selected.treatment_id)} /> : null}

      <Panel title="Offers" note="Each offer and where it is in review. Open one to edit it, score it and see its history.">
        {offers.length === 0 ? (
          <Empty>No offer yet. An offer says what the patient is invited to do, what makes it credible and what it costs them in effort. Create one below, from a playbook template or blank.</Empty>
        ) : (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Offer</th><th className={TH}>Treatment</th><th className={TH}>Status</th><th className={`${TH} text-right`}>Version</th><th className={`${TH} text-right`}>Self-assessment</th><th className={TH}>Updated</th></tr></thead>
              <tbody>
                {offers.map((o) => (
                  <tr key={o.id} className={o.id === selected?.id ? 'bg-[var(--color-page)]' : undefined}>
                    <td className={TD}>
                      <Link href={`/marketing/clients/${client.code}?tab=offers&offer=${o.id}`} aria-current={o.id === selected?.id ? 'true' : undefined} className={`${LINK} font-medium`}>{o.title}</Link>
                      {o.template_code ? <div className="text-xs text-[var(--color-muted)]">from template {o.template_code}</div> : null}
                    </td>
                    <td className={TD}>{treatmentName(o.treatment_id) ?? <span className="text-[var(--color-muted)]">Any</span>}</td>
                    <td className={TD}><StatusTag status={o.status} /></td>
                    <td className={`${TD} text-right tabular-nums`}>v{o.version}</td>
                    <td className={`${TD} whitespace-nowrap text-right tabular-nums`}>{total(o.score) === null ? '—' : `${total(o.score)} / 25`}</td>
                    <td className={`${TD} whitespace-nowrap`}>{fmtDate(o.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {writable ? (
        <Panel title="New offer" note="A template supplies a title and whatever answers it holds; the rest start empty for you to write. Either way the offer starts as a draft.">
          <form action={createOffer} className="flex flex-col gap-3">
            <input type="hidden" name="client_id" value={client.id} />
            <input type="hidden" name="code" value={client.code} />
            <div className={GRID2}>
              <Field label="Start from" hint={templates.length ? undefined : 'This client\'s playbooks hold no offer template yet.'}>
                <select name="template_id" defaultValue="" className={INPUT}>
                  <option value="">Blank offer</option>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.title}{t.review_state === 'needs_review' ? ' (starter template, needs review)' : ''}</option>)}
                </select>
              </Field>
              <Field label="Treatment" hint="Optional. A template sets it to its own treatment when left empty.">
                <select name="treatment_id" defaultValue="" className={INPUT}>
                  <option value="">Not specific to one treatment</option>
                  {mine.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </Field>
              <Field label="Title" hint="Required for a blank offer. Leave empty to use the template's title." wide>
                <input name="title" className={INPUT} />
              </Field>
            </div>
            <div><button type="submit" className={BUTTON_PRIMARY}>Create offer</button></div>
          </form>
          {templates.length ? (
            <details className="mt-4 text-sm">
              <summary className={`cursor-pointer ${LINK}`}>Read the {templates.length} offer {templates.length === 1 ? 'template' : 'templates'}</summary>
              <ul className="mt-2 flex flex-col gap-3">
                {templates.map((t) => (
                  <li key={t.id}>
                    <p className="flex flex-wrap items-center gap-1.5 font-medium">{t.title} <ReviewTag state={t.review_state} /></p>
                    {t.body ? <p className="mt-0.5 whitespace-pre-wrap text-[var(--color-muted)]">{t.body}</p> : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </Panel>
      ) : null}
    </div>
  )
}

async function Editor({ db, client, offer, can, treatment }: { db: Db; client: Client; offer: Offer; can: (p: MktPermission) => boolean; treatment: string | null }) {
  const versions = await list<Version>(db.from('mkt_versions').select('version, snapshot, note, created_at').eq('entity_type', 'offer').eq('entity_id', offer.id).order('version', { ascending: false }), 'versions')
  const flags = scanCopy([offer.title, ...Object.values(offer.body ?? {})].join('\n'))
  const sum = total(offer.score)
  const editable = can('write') && offer.status !== 'retired'
  const hidden = (
    <>
      <input type="hidden" name="code" value={client.code} />
      <input type="hidden" name="offer" value={offer.id} />
    </>
  )

  return (
    <Panel
      title={offer.title}
      note={`Version ${offer.version}${treatment ? ` · ${treatment}` : ''}${offer.template_code ? ` · from template ${offer.template_code}` : ''}`}
      actions={<><StatusTag status={offer.status} /><Link href={`/marketing/clients/${client.code}?tab=offers`} className={LINK}>Close</Link></>}
    >
      <div className="flex flex-col gap-4">
        {offer.status === 'approved' ? <p className="text-xs text-[var(--color-muted)]">Approved. Saving a change makes a new version and returns the offer to draft, because what was approved would no longer be what is here.</p> : null}
        {offer.status === 'retired' ? <Caveat>This offer is retired and kept as it was. Create a new offer to replace it.</Caveat> : null}

        {flags.length ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-medium text-[var(--color-muted)]">Wording worth a second look</p>
            <ul className="flex flex-wrap gap-1.5">{flags.map((f) => <li key={f}><Tag tone="wait">{f}</Tag></li>)}</ul>
            <p className="text-xs text-[var(--color-muted)]">A flag is a prompt for the reviewer to check, not a finding of fault. No flag does not mean the offer is compliant.</p>
          </div>
        ) : null}

        {editable ? (
          <form action={saveOffer} className="flex flex-col gap-4">
            {hidden}
            <Field label="Title">
              <input name="title" required defaultValue={offer.title} className={INPUT} />
            </Field>
            <div className={GRID2}>
              {Object.entries(OFFER_FIELDS).map(([key, label]) => (
                <Field key={key} label={label}>
                  <textarea name={`f_${key}`} defaultValue={offer.body?.[key] ?? ''} className={TEXTAREA} />
                </Field>
              ))}
            </div>
            <fieldset className="flex flex-col gap-2 rounded border border-[var(--color-line)] p-3">
              <legend className="px-1 text-xs font-medium text-[var(--color-muted)]">Self-assessment (review aid)</legend>
              <p className="text-xs text-[var(--color-muted)]">Your own reading of the offer, 1 (weak) to 5 (strong). It helps a reviewer see where you think it is thin. It is not a measurement and predicts nothing.</p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {SCORE_FIELDS.map(([key, label]) => (
                  <Field key={key} label={label}>
                    <select name={`s_${key}`} defaultValue={offer.score?.[key] ? String(offer.score[key]) : ''} className={INPUT}>
                      <option value="">—</option>
                      {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </Field>
                ))}
              </div>
              <p className="text-sm">Total: <span className="font-medium tabular-nums">{sum === null ? '—' : `${sum} / 25`}</span>{sum === null ? <span className="text-xs text-[var(--color-muted)]"> (shown when all five are scored)</span> : null}</p>
            </fieldset>
            <div><button type="submit" className={BUTTON_PRIMARY}>Save as version {offer.version + 1}</button></div>
          </form>
        ) : (
          <dl className={GRID2}>
            {Object.entries(OFFER_FIELDS).map(([key, label]) => <Fact key={key} label={label}>{offer.body?.[key] ?? ''}</Fact>)}
            <Fact label="Self-assessment (review aid)">{sum === null ? '' : `${sum} / 25`}</Fact>
          </dl>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--color-line)] pt-3">
          <span className="text-xs text-[var(--color-muted)]">Workflow:</span>
          {offer.status === 'draft' && can('write') ? <form action={sendOfferForReview}>{hidden}<button type="submit" className={BUTTON}>Send for review</button></form> : null}
          {offer.status === 'in_review' && can('approve') ? <form action={approveOffer}>{hidden}<button type="submit" className={BUTTON_PRIMARY}>Approve</button></form> : null}
          {offer.status === 'in_review' && !can('approve') ? <span className="text-xs text-[var(--color-muted)]">Waiting for someone with the approve permission.</span> : null}
          {offer.status !== 'retired' && can('write') ? <form action={retireOffer}>{hidden}<button type="submit" className={BUTTON_DANGER}>Retire</button></form> : null}
          {offer.status === 'retired' ? <span className="text-xs text-[var(--color-muted)]">Retired offers do not change.</span> : null}
        </div>

        <details>
          <summary className={`cursor-pointer text-sm ${LINK}`}>Version history ({versions.length})</summary>
          {versions.length === 0 ? <p className="mt-2 text-sm text-[var(--color-muted)]">No version is on record for this offer.</p> : (
            <ol className="mt-2 flex flex-col gap-2 text-sm">
              {versions.map((v) => (
                <li key={v.version} className="rounded border border-[var(--color-line)] p-3">
                  <details>
                    <summary className="cursor-pointer">
                      <span className="font-medium">v{v.version}</span> · {fmtWhen(v.created_at)}{v.note ? ` · ${v.note}` : ''}{v.version === offer.version ? ' · current' : ''}
                    </summary>
                    <dl className={`${GRID2} mt-2`}>
                      <Fact label="Title">{v.snapshot?.title ?? ''}</Fact>
                      <Fact label="Self-assessment">{total(v.snapshot?.score) === null ? '' : `${total(v.snapshot?.score)} / 25`}</Fact>
                      {Object.entries(OFFER_FIELDS).map(([key, label]) => <Fact key={key} label={label}>{v.snapshot?.body?.[key] ?? ''}</Fact>)}
                    </dl>
                  </details>
                </li>
              ))}
            </ol>
          )}
        </details>
      </div>
    </Panel>
  )
}
