import Link from 'next/link'
import type { SessionUser } from '@/lib/auth'
import { BUTTON_PRIMARY, CODE, Fact, Field, GRID2, INPUT, LINK, Panel, fmtDate } from '@/components/marketing/ui'
import { list, type Db } from '@/lib/marketing/service'
import type { Client } from '@/lib/marketing/types'
import { saveSettings } from '../actions'
import { organisations, people } from '../load'

/**
 * The few things about a client that are not its profile: what it is called,
 * whether it is being worked on, who answers for it, and which CRM
 * organisation it is. Linking never creates or changes an organisation.
 */
export async function SettingsTab({ db, client, writable, session }: { db: Db; client: Client; writable: boolean; session: SessionUser }) {
  const [orgs, linked, owners] = await Promise.all([
    organisations(db),
    list<{ id: string; organization_id: string | null }>(db.from('mkt_clients').select('id, organization_id').not('organization_id', 'is', null), 'linked organisations'),
    people(db, session.id, session.email, [client.owner_id]),
  ])
  const taken = linked.filter((l) => l.id !== client.id).map((l) => l.organization_id)
  const free = orgs.filter((o) => !taken.includes(o.id))
  const current = orgs.find((o) => o.id === client.organization_id)
  const statuses: [string, string][] = client.status === 'onboarding'
    ? [['onboarding', 'Onboarding'], ['archived', 'Archived']]
    : [['active', 'Active'], ['paused', 'Paused'], ['archived', 'Archived']]

  return (
    <div className="flex flex-col gap-4">
      <Panel title="Client settings">
        <dl className={`${GRID2} mb-4`}>
          <Fact label="Code"><span className={CODE}>{client.code}</span></Fact>
          <Fact label="Created">{fmtDate(client.created_at)}</Fact>
          <Fact label="Owner">{owners.find((o) => o.id === client.owner_id)?.label ?? ''}</Fact>
          <Fact label="Organisation">{current ? `${current.name} (${current.status})` : client.organization_id ? 'Linked' : 'Not linked'}</Fact>
        </dl>
        {writable ? (
          <form action={saveSettings} className="flex flex-col gap-4 border-t border-[var(--color-line)] pt-4">
            <input type="hidden" name="client_id" value={client.id} />
            <input type="hidden" name="code" value={client.code} />
            <div className={GRID2}>
              <Field label="Name">
                <input name="name" required defaultValue={client.name} className={INPUT} />
              </Field>
              <Field
                label="Status"
                hint={client.status === 'onboarding'
                  ? 'A client becomes active on the last step of onboarding, where what it inherits is read first.'
                  : 'Paused and archived clients keep all their records. Archived clients leave the coverage matrix.'}
              >
                <select name="status" defaultValue={client.status} className={INPUT}>
                  {statuses.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <Field label="Owner" hint="The member of staff who answers for this client.">
                <select name="owner_id" defaultValue={client.owner_id ?? ''} className={INPUT}>
                  <option value="">Nobody</option>
                  {owners.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </Field>
              <Field label="CRM organisation" hint="Enquiry, booking and treatment counts are read from the linked organisation, as counts only. Organisations linked to another client are not listed.">
                <select name="organization_id" defaultValue={client.organization_id ?? ''} className={INPUT}>
                  <option value="">None</option>
                  {free.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select>
              </Field>
            </div>
            <div><button type="submit" className={BUTTON_PRIMARY}>Save settings</button></div>
          </form>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">Your role can read these settings but not change them.</p>
        )}
      </Panel>
      {client.status === 'onboarding' ? (
        <p className="text-sm text-[var(--color-muted)]">
          <Link href={`/marketing/clients/${client.code}/onboarding?step=${client.onboarding_step}`} className={LINK}>Resume onboarding</Link> to activate this client.
        </p>
      ) : null}
    </div>
  )
}
