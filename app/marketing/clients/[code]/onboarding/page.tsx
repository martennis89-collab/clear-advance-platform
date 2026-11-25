import Link from 'next/link'
import { BUTTON, BUTTON_PRIMARY, Caveat, Empty, Fact, GRID2, GRID4, Figure, INPUT, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TH, Tag, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { loadMatrix, type MatrixTreatment } from '@/lib/marketing/matrix'
import { fmtMoney } from '@/lib/marketing/metrics'
import { list, type Db } from '@/lib/marketing/service'
import type { Client, ClientTreatment, Playbook, Task, Treatment } from '@/lib/marketing/types'
import { activateClient, saveOnboardingStep } from '../../actions'
import { LAST_STEP, STEPS } from '../../fields'
import { findClient, organisations } from '../../load'
import { BrandFields, ChannelFields, ClinicalFields, CommercialFields, FormGrid, IdentityCore, IdentityFields, StepIndicator } from '../../parts'

export const dynamic = 'force-dynamic'

const NOTES: Record<number, string> = {
  1: 'Who the client is and which CRM organisation, if any, it corresponds to.',
  2: 'What every creative for this client must look and sound like. These answers are written into each brief.',
  3: 'What the clinic can do and what may be said about it. Record only what has been verified.',
  4: 'Budget, fees and how the clinic sells. Terms stay marked unconfirmed until the client has agreed to them.',
  5: 'Where the client is present and who does what after an enquiry arrives.',
  6: 'Which treatments the agency markets for this client. Each one inherits its master playbook.',
  7: 'What this client inherits and what is waiting. Read it before activating.',
}

/**
 * The onboarding wizard: one step per page, the step in the URL, a draft saved
 * every time. It only ever describes the client; nothing here publishes,
 * launches or sends anything, including the last button.
 */
export default async function OnboardingPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ step?: string; error?: string; ok?: string }> }) {
  const [{ code }, q] = await Promise.all([params, searchParams])
  const { db, can } = await requireMarketing()
  const client = await findClient(db, code)
  const reached = Math.min(Math.max(client.onboarding_step, 1), LAST_STEP)
  const asked = Number(q.step ?? reached)
  // A step not reached yet cannot be opened from the address bar either.
  const step = Number.isInteger(asked) && asked >= 1 && asked <= reached ? asked : reached
  const base = `/marketing/clients/${client.code}/onboarding`
  const writable = can('write')

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`Onboarding: ${client.name}`}
        lead="Each step is saved as a draft. You can leave at any point and resume from the client list."
        crumbs={[['Marketing OS', '/marketing'], ['Clients', '/marketing/clients'], [client.name, `/marketing/clients/${client.code}`]]}
        actions={<StatusTag status={client.status} />}
      />
      <Notice error={q.error} ok={q.ok} />
      {client.status !== 'onboarding' ? (
        <Caveat>This client has finished onboarding. The steps can still be reopened and corrected; the same facts are also on the client&apos;s Profile and Treatments tabs.</Caveat>
      ) : null}
      <StepIndicator current={step} reached={reached} base={base} />

      <Panel title={`${step}. ${STEPS[step - 1][1]}`} note={NOTES[step]}>
        {step === LAST_STEP ? (
          <Review db={db} client={client} writable={writable} />
        ) : !writable ? (
          <p className="text-sm text-[var(--color-muted)]">Your role can read this client but not change it.</p>
        ) : (
          <form action={saveOnboardingStep} className="flex flex-col gap-4">
            <input type="hidden" name="client_id" value={client.id} />
            <input type="hidden" name="code" value={client.code} />
            <input type="hidden" name="step" value={step} />
            {step === 1 ? <Identity db={db} client={client} /> : null}
            {step === 2 ? <FormGrid><BrandFields client={client} /></FormGrid> : null}
            {step === 3 ? <FormGrid><ClinicalFields client={client} /></FormGrid> : null}
            {step === 4 ? <FormGrid><CommercialFields client={client} /></FormGrid> : null}
            {step === 5 ? <FormGrid><ChannelFields client={client} /></FormGrid> : null}
            {step === 6 ? <Treatments db={db} client={client} /> : null}
            <div className="flex flex-wrap items-center gap-2">
              {step > 1 ? <Link href={`${base}?step=${step - 1}`} className={BUTTON}>Back</Link> : null}
              <button type="submit" name="intent" value="next" className={BUTTON_PRIMARY}>Save and continue</button>
              <button type="submit" name="intent" value="stay" className={BUTTON}>Save draft</button>
            </div>
          </form>
        )}
      </Panel>
    </div>
  )
}

async function Identity({ db, client }: { db: Db; client: Client }) {
  const [orgs, linked] = await Promise.all([
    organisations(db),
    list<{ id: string; organization_id: string | null }>(db.from('mkt_clients').select('id, organization_id').not('organization_id', 'is', null), 'linked organisations'),
  ])
  return (
    <FormGrid>
      <IdentityCore client={client} orgs={orgs} linkedElsewhere={linked.filter((l) => l.id !== client.id).map((l) => l.organization_id!)} />
      <IdentityFields client={client} />
    </FormGrid>
  )
}

async function Treatments({ db, client }: { db: Db; client: Client }) {
  const [treatments, playbooks, cts] = await Promise.all([
    list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false).order('sort'), 'treatments'),
    list<Playbook>(db.from('mkt_playbooks').select('*'), 'playbooks'),
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').eq('client_id', client.id), 'client treatments'),
  ])
  if (!treatments.length) {
    return <Empty action={<Link href="/marketing/playbooks" className={LINK}>Open treatment playbooks</Link>}>No treatments exist yet. Treatments and their playbooks are created in the master library first.</Empty>
  }
  return (
    <div className="flex flex-col gap-3">
      <div className={TABLE_WRAP}>
        <table className={TABLE}>
          <thead>
            <tr>
              <th className={TH}>Treatment</th>
              <th className={TH}>Playbook</th>
              <th className={TH}>Priority</th>
            </tr>
          </thead>
          <tbody>
            {treatments.map((t, i) => {
              const playbook = playbooks.find((p) => p.treatment_id === t.id)
              const ct = cts.find((c) => c.treatment_id === t.id)
              return (
                <tr key={t.id}>
                  <td className={TD}>
                    <label className="flex items-start gap-2">
                      {/* An assigned treatment stays assigned: it has tasks and may have work. It is paused or archived on the Treatments tab. */}
                      <input type="checkbox" name="treatment" value={t.id} defaultChecked={Boolean(ct)} className="mt-1" />
                      <span>
                        <span className="font-medium">{t.name}</span>
                        {t.kind === 'b2b' ? <span className="text-[var(--color-muted)]"> · B2B</span> : null}
                        {ct ? <span className="block text-xs text-[var(--color-muted)]">Already assigned, on playbook version {ct.playbook_version}</span> : null}
                      </span>
                    </label>
                  </td>
                  <td className={TD}>
                    {playbook ? (
                      <span className="flex flex-wrap items-center gap-1.5">
                        {playbook.maturity === 'developed' ? <Tag tone="good">Developed</Tag> : <Tag tone="wait" title="Starter content. Not validated marketing intelligence until someone reviews it.">Starter — needs review</Tag>}
                        <span className="text-xs text-[var(--color-muted)]">{playbook.published_version ? `published v${playbook.published_version}` : 'not published yet; assigning publishes v1'}</span>
                      </span>
                    ) : <span className="text-xs text-[var(--color-muted)]">No playbook yet: nothing to inherit</span>}
                  </td>
                  <td className={TD}>
                    <label>
                      <span className="sr-only">Priority for {t.name}</span>
                      <input name={`priority_${t.id}`} type="number" min={1} max={999} defaultValue={ct?.priority ?? (i + 1) * 10} className={`${INPUT} w-20`} />
                    </label>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[var(--color-muted)]">
        Lower priority numbers come first. Saving a ticked treatment pins the playbook version this client works from and creates its onboarding tasks. Unticking a treatment that is already assigned does not remove it.
      </p>
    </div>
  )
}

/** Unique concepts of one client treatment with their cell for this client; a concept under two angles is counted once. */
function inherited(t: MatrixTreatment, clientId: string) {
  const seen = new Map<string, { code: string; title: string; status: string; reason: string | null }>()
  for (const a of t.angles) {
    for (const c of a.concepts) {
      const cell = c.cells[clientId]
      if (cell && !seen.has(c.concept.id)) seen.set(c.concept.id, { code: c.concept.code, title: c.concept.title, status: cell.applicability, reason: cell.applicabilityReason })
    }
  }
  return [...seen.values()]
}

async function Review({ db, client, writable }: { db: Db; client: Client; writable: boolean }) {
  const [matrix, knowledge, tasks] = await Promise.all([
    loadMatrix(db, { clientId: client.id }),
    list<{ category: string }>(db.from('mkt_knowledge').select('category').eq('status', 'approved'), 'knowledge'),
    list<Task>(db.from('mkt_tasks').select('*').eq('client_id', client.id).order('due_date'), 'tasks'),
  ])
  const byCategory = new Map<string, number>()
  for (const k of knowledge) byCategory.set(k.category, (byCategory.get(k.category) ?? 0) + 1)
  const standards: [string, string][] = [['testing_methodology', 'Testing methodology'], ['reporting_standard', 'Reporting standards']]
  const other = [...byCategory.entries()].filter(([c]) => !standards.some(([k]) => k === c)).sort((a, b) => a[0].localeCompare(b[0]))
  const open = tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled')

  return (
    <div className="flex flex-col gap-5">
      <dl className={GRID2}>
        <Fact label="Client">{client.name} ({client.code}) · {client.kind === 'internal' ? 'Internal brand' : 'Clinic'}</Fact>
        <Fact label="Organisation">{client.organization_id ? 'Linked to its CRM organisation' : 'Not linked. Enquiry and booking counts cannot be read until it is.'}</Fact>
        <Fact label="Monthly advertising budget">{client.monthly_budget === null ? '' : `${fmtMoney(client.monthly_budget, client.currency)}${client.commercial_confirmed ? '' : ' (unconfirmed)'}`}</Fact>
        <Fact label="Verified facts">{client.verified_facts.length ? `${client.verified_facts.length} ticked` : 'None ticked. Concepts that need a verified fact will be held for review.'}</Fact>
      </dl>
      {!client.commercial_confirmed ? <Caveat>Commercial terms are not confirmed with the client. Activation is still possible; economics and reports will say the terms are unconfirmed. <Link href={`/marketing/clients/${client.code}/onboarding?step=4`} className={LINK}>Go to step 4</Link></Caveat> : null}

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">Inherited per treatment</h3>
        {matrix.treatments.length === 0 ? (
          <Empty action={<Link href={`/marketing/clients/${client.code}/onboarding?step=6`} className={LINK}>Choose treatments</Link>}>No treatment is assigned, so nothing is inherited yet. A client needs at least one treatment before it can be activated.</Empty>
        ) : matrix.treatments.map((t) => {
          const concepts = inherited(t, client.id)
          const held = concepts.filter((c) => c.status === 'requires_review')
          const out = concepts.filter((c) => c.status === 'not_applicable')
          const ct = t.columns[0]?.ct
          return (
            <div key={t.treatment.id} className="rounded border border-[var(--color-line)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-sm font-medium">{t.treatment.name}</h4>
                {t.playbook.maturity === 'starter' ? <Tag tone="wait">Starter playbook — needs review</Tag> : <Tag tone="good">Developed playbook</Tag>}
                {ct ? <span className="text-xs text-[var(--color-muted)]">pinned to version {ct.playbook_version}</span> : null}
              </div>
              <dl className={`${GRID4} mt-3`}>
                <Figure label="Angles" value={t.angles.length} />
                <Figure label="Concepts applicable" value={concepts.filter((c) => c.status === 'applicable').length} note={`of ${concepts.length} inherited`} />
                <Figure label="Held for review" value={held.length} />
                <Figure label="Not applicable" value={out.length} />
              </dl>
              {held.length ? (
                <details className="mt-3 text-sm">
                  <summary className="cursor-pointer text-[var(--color-muted)]">Why {held.length} {held.length === 1 ? 'concept is' : 'concepts are'} held</summary>
                  <ul className="mt-2 flex flex-col gap-1">
                    {held.map((c) => <li key={c.code}><span className="font-medium">{c.code}</span> {c.title} — <span className="text-amber-900">{c.reason ?? 'Marked for review'}</span></li>)}
                  </ul>
                </details>
              ) : null}
            </div>
          )
        })}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Global standards that apply</h3>
        <p className="text-xs text-[var(--color-muted)]">Approved items of master marketing intelligence, by category. They apply to every client and are not copied.</p>
        {knowledge.length === 0 ? (
          <p className="text-sm text-[var(--color-muted)]">No knowledge item is approved yet. <Link href="/marketing/intelligence" className={LINK}>Open marketing intelligence</Link></p>
        ) : (
          <ul className="flex flex-wrap gap-1.5 text-sm">
            {standards.map(([key, label]) => <li key={key}><Tag tone={byCategory.get(key) ? 'info' : 'quiet'}>{label}: {byCategory.get(key) ?? 0}</Tag></li>)}
            {other.map(([key, n]) => <li key={key}><Tag>{key.replaceAll('_', ' ')}: {n}</Tag></li>)}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Tasks created ({open.length} open)</h3>
        {tasks.length === 0 ? (
          <p className="text-sm text-[var(--color-muted)]">None yet. Onboarding tasks are created when a treatment is assigned in step 6.</p>
        ) : (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Task</th><th className={TH}>Category</th><th className={TH}>Due</th><th className={TH}>Status</th></tr></thead>
              <tbody>
                {tasks.slice(0, 40).map((t) => (
                  <tr key={t.id}>
                    <td className={TD}><Link href={`/marketing/tasks?task=${t.id}`} className={LINK}>{t.title}</Link></td>
                    <td className={TD}>{t.category}</td>
                    <td className={`${TD} whitespace-nowrap`}>{fmtDate(t.due_date)}</td>
                    <td className={TD}><StatusTag status={t.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--color-line)] pt-4">
        <Link href={`/marketing/clients/${client.code}/onboarding?step=${LAST_STEP - 1}`} className={BUTTON}>Back</Link>
        {client.status === 'onboarding' && writable ? (
          <form action={activateClient}>
            <input type="hidden" name="client_id" value={client.id} />
            <input type="hidden" name="code" value={client.code} />
            <button type="submit" className={BUTTON_PRIMARY}>Activate client</button>
          </form>
        ) : (
          <Link href={`/marketing/clients/${client.code}`} className={BUTTON_PRIMARY}>Open client workspace</Link>
        )}
        <p className="text-xs text-[var(--color-muted)]">Activating marks the client as active. It does not create, publish or launch anything.</p>
      </div>
    </div>
  )
}
