import Link from 'next/link'
import { BudgetPlanner } from '@/components/marketing/run-budget'
import {
  BUTTON, BUTTON_PRIMARY, CODE, Empty, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtDate,
} from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { fmtMoney } from '@/lib/marketing/metrics'
import { adSetName, campaignName } from '@/lib/marketing/naming'
import { getSettings, list } from '@/lib/marketing/service'
import { CAMPAIGN_DELIVERY_LABELS, campaignDelivery } from '@/lib/marketing/status'
import { CAMPAIGN_STATUS_LABELS, type Ad, type Campaign, type Client, type ClientTreatment, type Treatment } from '@/lib/marketing/types'
import { createCampaign } from './actions'
import { CAMPAIGN_STATUSES, CHECKLIST, DEFAULT_STRUCTURE, PLATFORMS, STRUCTURE_FIELDS, checklistDone, isExternal, labelOf, staffOptions } from './plan'

export const dynamic = 'force-dynamic'

/**
 * Campaign plans and the campaigns that were imported or entered by hand.
 *
 * A row here is a record of a campaign, with where its facts came from. It is
 * not a connection to Ads Manager: nothing on this page publishes, pauses or
 * spends.
 */
export default async function CampaignsPage({ searchParams }: { searchParams: Promise<{ client?: string; status?: string; origin?: string; platform?: string; new?: string; error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can, session } = await requireMarketing()

  const clients = await list<Client>(db.from('mkt_clients').select('*').order('name'), 'clients')
  const chosen = clients.find((c) => c.code === q.client) ?? null
  const status = CAMPAIGN_STATUSES.find((s) => s === q.status)
  const platform = PLATFORMS.find(([key]) => key === q.platform)?.[0]
  const origin = q.origin === 'internal' || q.origin === 'external' ? q.origin : null

  let query = db.from('mkt_campaigns').select('*').order('created_at', { ascending: false }).limit(500)
  if (chosen) query = query.eq('client_id', chosen.id)
  if (status) query = query.eq('status', status)
  else query = query.neq('status', 'archived')
  if (platform) query = query.eq('platform', platform)
  if (origin) query = query.eq('origin', origin)
  const campaigns = await list<Campaign>(query, 'campaigns')
  const ads = campaigns.length
    ? await list<Pick<Ad, 'campaign_id' | 'publication_status' | 'delivery_status' | 'concept_id'>>(db.from('mkt_ads').select('campaign_id, publication_status, delivery_status, concept_id').in('campaign_id', campaigns.map((c) => c.id)).limit(5000), 'ads')
    : []
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const filtered = Boolean(chosen || status || platform || origin)
  const newHref = `/marketing/campaigns?new=1${chosen ? `&client=${chosen.code}` : ''}`

  return (
    <>
      <PageHeader
        title="Campaigns"
        lead="Campaign plans, launch checklists and the ads that carry each creative. This workspace records what the team plans and what Ads Manager reported; it does not publish to Meta."
        crumbs={[['Marketing OS', '/marketing']]}
        actions={
          <>
            <Link href="/marketing/campaigns/import" className={BUTTON}>Import performance</Link>
            {can('write') ? <Link href={newHref} className={BUTTON_PRIMARY}>New campaign plan</Link> : null}
          </>
        }
      />
      <Notice error={q.error} ok={q.ok} />

      {q.new === '1' && can('write') ? <NewPlan clients={clients} chosen={chosen} db={db} me={{ id: session.id, email: session.email }} /> : null}

      <form method="get" className="flex flex-wrap items-end gap-3">
        <Field label="Client">
          <select name="client" defaultValue={chosen?.code ?? ''} className={INPUT}>
            <option value="">All clients</option>
            {clients.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Status">
          <select name="status" defaultValue={status ?? ''} className={INPUT}>
            <option value="">All but archived</option>
            {CAMPAIGN_STATUSES.map((s) => <option key={s} value={s}>{CAMPAIGN_STATUS_LABELS[s]}</option>)}
          </select>
        </Field>
        <Field label="Origin">
          <select name="origin" defaultValue={origin ?? ''} className={INPUT}>
            <option value="">Made here and recorded from the platform</option>
            <option value="internal">Made here</option>
            <option value="external">Recorded from the platform</option>
          </select>
        </Field>
        <Field label="Platform">
          <select name="platform" defaultValue={platform ?? ''} className={INPUT}>
            <option value="">All platforms</option>
            {PLATFORMS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </Field>
        <button type="submit" className={BUTTON}>Filter</button>
        {filtered ? <Link href="/marketing/campaigns" className={`${LINK} pb-2 text-sm`}>Clear</Link> : null}
      </form>

      {campaigns.length ? (
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>Campaign</th>
                <th className={TH}>Client</th>
                <th className={TH}>Status</th>
                <th className={TH}>Source</th>
                <th className={TH}>Budget / month</th>
                <th className={TH}>Launch</th>
                <th className={TH}>Review</th>
                <th className={TH}>Ads</th>
                <th className={TH}>Delivering</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => {
                const own = ads.filter((a) => a.campaign_id === c.id)
                const client = clientOf.get(c.client_id)
                const unclassified = own.filter((a) => !a.concept_id).length
                return (
                  <tr key={c.id}>
                    <td className={TD}>
                      <Link href={`/marketing/campaigns/${c.id}`} className={`${LINK} break-all`}>{c.name}</Link>
                      <p className="text-xs text-[var(--color-muted)]">
                        {labelOf(PLATFORMS, c.platform)} · {c.objective}
                        {c.status === 'draft' || c.status === 'awaiting_approval' ? ` · checklist ${checklistDone(c)}/${CHECKLIST.length}` : ''}
                        {unclassified ? ` · ${unclassified} unclassified ad${unclassified === 1 ? '' : 's'}` : ''}
                      </p>
                    </td>
                    <td className={TD}>{client ? <Link href={`/marketing/clients/${client.code}`} className={LINK}>{client.name}</Link> : '—'}</td>
                    <td className={TD}>
                      <StatusTag status={c.status} />
                      {isExternal(c) ? <Tag tone="wait" title="It was already running at the platform when it was first recorded. Nobody here approved it.">Externally live, not internally approved</Tag> : null}
                      <span className="block text-xs text-[var(--color-muted)]">{CAMPAIGN_DELIVERY_LABELS[campaignDelivery(own)]}</span>
                    </td>
                    <td className={TD}><SourceTag source={c.data_source} /></td>
                    <td className={`${TD} tabular-nums`}>{fmtMoney(c.monthly_budget, client?.currency)}</td>
                    <td className={`${TD} whitespace-nowrap`}>{fmtDate(c.launch_date)}</td>
                    <td className={`${TD} whitespace-nowrap`}>{fmtDate(c.review_date)}</td>
                    <td className={`${TD} tabular-nums`}>{own.length}</td>
                    <td className={`${TD} tabular-nums`}>{own.filter((a) => a.delivery_status === 'delivering').length}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {can('write') ? <Link href={newHref} className={BUTTON_PRIMARY}>Plan a campaign</Link> : null}
              <Link href="/marketing/campaigns/import" className={BUTTON}>Import a performance export</Link>
            </div>
          }
        >
          {filtered
            ? 'No campaign matches these filters.'
            : 'No campaigns yet. A campaign is planned here before it is built in Ads Manager, or arrives when a performance export is imported.'}
        </Empty>
      )}
      <p className="text-xs text-[var(--color-muted)]">
        &ldquo;Delivering&rdquo; counts ads where delivery was observed (figures on file in the last three days, or a person confirmed it). A published ad that is not being shown is not counted.
      </p>
    </>
  )
}

async function NewPlan({ clients, chosen, db, me }: { clients: Client[]; chosen: Client | null; db: Awaited<ReturnType<typeof requireMarketing>>['db']; me: { id: string; email: string | null } }) {
  const usable = clients.filter((c) => c.status !== 'archived')
  if (!usable.length) {
    return (
      <Panel title="New campaign plan">
        <Empty action={<Link href="/marketing/clients" className={BUTTON}>Go to clients</Link>}>A campaign belongs to a client, and there is no client yet.</Empty>
      </Panel>
    )
  }
  if (!chosen) {
    return (
      <Panel title="New campaign plan" note="Step 1 of 2: whose campaign is it?">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="new" value="1" />
          <Field label="Client">
            <select name="client" required className={INPUT} defaultValue="">
              <option value="" disabled>Choose a client</option>
              {usable.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
            </select>
          </Field>
          <button type="submit" className={BUTTON_PRIMARY}>Continue</button>
          <Link href="/marketing/campaigns" className={`${LINK} pb-2 text-sm`}>Cancel</Link>
        </form>
      </Panel>
    )
  }

  const [cts, treatments, settings, people] = await Promise.all([
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', chosen.id).neq('status', 'archived').order('priority'), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
    getSettings(db),
    staffOptions(db, me),
  ])
  const treatmentOf = (ct: ClientTreatment) => treatments.find((t) => t.id === ct.treatment_id)
  const first = cts[0]

  return (
    <Panel title={`New campaign plan for ${chosen.name}`} note="A plan is a record for the team. Creating it publishes nothing." actions={<Link href="/marketing/campaigns" className={LINK + ' text-sm'}>Cancel</Link>}>
      <div className="flex flex-col gap-5">
        <form action={createCampaign} className="flex flex-col gap-4">
          <input type="hidden" name="client_id" value={chosen.id} />
          {/* A refused plan comes back to this client's form, not to "whose campaign is it?". */}
          <input type="hidden" name="back" value={`/marketing/campaigns?new=1&client=${chosen.code}`} />
          <div className={GRID2}>
            <Field label="Treatment" hint={cts.length ? undefined : 'No treatment is assigned to this client yet; the plan can still be created with a name typed by hand.'}>
              <select name="client_treatment_id" className={INPUT} defaultValue={first?.id ?? ''}>
                <option value="">No treatment</option>
                {cts.map((ct) => <option key={ct.id} value={ct.id}>{treatmentOf(ct)?.name ?? 'Treatment'}</option>)}
              </select>
            </Field>
            <Field label="Platform">
              <select name="platform" className={INPUT} defaultValue="meta">
                {PLATFORMS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </Field>
            <Field label="Objective"><input name="objective" defaultValue="leads" className={INPUT} /></Field>
            <Field label="Campaign name" hint="Leave empty to use the recommended name for the chosen treatment, objective and area.">
              <input name="name" className={INPUT} maxLength={200} />
            </Field>
            <Field label="Geographic targeting" hint="For example: Sofia +25 km."><input name="geo" className={INPUT} /></Field>
            <Field label="Eligibility constraints" hint="Age, language, anything the clinic cannot serve."><input name="eligibility" className={INPUT} /></Field>
            <Field label={`Monthly budget (${chosen.currency})`}><input name="monthly_budget" inputMode="decimal" defaultValue={first?.monthly_budget ?? chosen.monthly_budget ?? ''} className={INPUT} /></Field>
            <Field label={`Daily budget (${chosen.currency})`}><input name="daily_budget" inputMode="decimal" className={INPUT} /></Field>
            <Field label="Landing URL"><input name="landing_url" type="url" defaultValue={first?.landing_url ?? ''} className={INPUT} /></Field>
            <Field label="Conversion event" hint="The event the campaign optimises for, as it is named in the pixel or container."><input name="conversion_event" className={INPUT} /></Field>
            <Field label="Launch date"><input name="launch_date" type="date" className={INPUT} /></Field>
            <Field label="Review date"><input name="review_date" type="date" className={INPUT} /></Field>
            <Field label="Owner">
              <select name="owner_id" className={INPUT} defaultValue={me.id}>
                <option value="">Nobody yet</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </Field>
            <Field label="Tracking note"><input name="tracking_note" className={INPUT} /></Field>
            <Field label="Risks" wide><textarea name="risks" className={TEXTAREA} /></Field>
          </div>

          <fieldset className="flex flex-col gap-3 rounded border border-[var(--color-line)] p-3">
            <legend className="px-1 text-xs font-medium text-[var(--color-muted)]">Architecture</legend>
            <p className="text-xs leading-5 text-[var(--color-muted)]">
              Prefilled with the agency&apos;s default for local dental lead generation on Meta: one consolidated ad set, several distinct concepts inside it. An ad set per angle is not created for you; if this plan needs one, write it and the reason under &ldquo;Exceptions and reasoning&rdquo;.
            </p>
            <div className={GRID2}>
              {STRUCTURE_FIELDS.map(([key, label]) => (
                <Field key={key} label={label} wide={key === 'exceptions'}>
                  <textarea name={`structure_${key}`} defaultValue={DEFAULT_STRUCTURE[key]} className={`${INPUT} min-h-14 leading-5`} />
                </Field>
              ))}
            </div>
          </fieldset>

          <div><button type="submit" className={BUTTON_PRIMARY}>Create plan</button></div>
        </form>

        {cts.length ? (
          <div className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
            <p className="font-medium">Recommended names (the area is appended when one is given)</p>
            <ul className="flex flex-col gap-1">
              {cts.map((ct) => {
                const t = treatmentOf(ct)
                return t ? (
                  <li key={ct.id} className="break-all">
                    {t.name}: campaign <span className={CODE}>{campaignName(settings.agency_code, chosen.code, t.code, 'leads')}</span> · ad set <span className={CODE}>{adSetName(settings.agency_code, chosen.code, t.code)}</span>
                  </li>
                ) : null
              })}
            </ul>
            <p>Recommendations only. The names are typed into Ads Manager by a person.</p>
          </div>
        ) : null}

        <div className="border-t border-[var(--color-line)] pt-4">
          <h3 className="mb-2 text-sm font-medium">Budget planner</h3>
          <BudgetPlanner heuristics={settings.budget_heuristics ?? []} currency={chosen.currency} initialMonthly={first?.monthly_budget ?? chosen.monthly_budget} />
        </div>
      </div>
    </Panel>
  )
}
