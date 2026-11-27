import Link from 'next/link'
import { BUTTON_SMALL, CODE, Caveat, LINK, Notice, PageHeader, StatusTag, Tabs } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { findClient } from '../load'
import { MatrixTab } from './matrix'
import { NotesTab } from './notes'
import { OffersTab } from './offers'
import { OverviewTab } from './overview'
import { ProfileTab } from './profile'
import { SettingsTab } from './settings'
import { TreatmentsTab } from './treatments'
import { WorkTab } from './work'

export const dynamic = 'force-dynamic'

const TABS: [string, string][] = [
  ['overview', 'Overview'], ['profile', 'Profile'], ['treatments', 'Treatments'], ['matrix', 'Matrix'],
  ['offers', 'Offers'], ['work', 'Work'], ['notes', 'Notes'], ['settings', 'Settings'],
]

export interface ClientQuery { tab?: string; error?: string; ok?: string; offer?: string; ct?: string; concept?: string }

/**
 * One client's workspace. The tab is in the URL, so each view can be linked
 * to; every tab reads the same client row and its own records, as the
 * signed-in member of staff.
 */
export default async function ClientPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<ClientQuery> }) {
  const [{ code }, q] = await Promise.all([params, searchParams])
  const { db, can, session } = await requireMarketing()
  const client = await findClient(db, code)
  const tab = TABS.some(([key]) => key === q.tab) ? q.tab! : 'overview'
  const base = `/marketing/clients/${client.code}`

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={client.name}
        lead={<><span className={CODE}>{client.code}</span> · {client.kind === 'internal' ? 'Internal brand' : 'Clinic'} · {client.organization_id ? 'linked to its CRM organisation' : 'not linked to an organisation'}</>}
        crumbs={[['Marketing OS', '/marketing'], ['Clients', '/marketing/clients']]}
        actions={<><StatusTag status={client.status} /><Link href={`/marketing/studio?client=${client.code}`} className={BUTTON_SMALL}>Create brief</Link></>}
      />
      <Notice error={q.error} ok={q.ok} />
      {client.status === 'onboarding' ? (
        <Caveat>
          Onboarding is not finished (step {client.onboarding_step} of 7). <Link href={`${base}/onboarding?step=${client.onboarding_step}`} className={LINK}>Resume onboarding</Link>
        </Caveat>
      ) : null}
      {!client.commercial_confirmed ? (
        <Caveat>
          Commercial terms are not confirmed with the client. Budget, retainer and fee figures are shown as unconfirmed until someone confirms them. <Link href={`${base}?tab=profile#commercial`} className={LINK}>Review the terms</Link>
        </Caveat>
      ) : null}
      <Tabs tabs={TABS} active={tab} base={base} />

      {tab === 'overview' ? <OverviewTab db={db} client={client} /> : null}
      {tab === 'profile' ? <ProfileTab client={client} writable={can('write')} /> : null}
      {tab === 'treatments' ? <TreatmentsTab db={db} client={client} writable={can('write')} /> : null}
      {tab === 'matrix' ? <MatrixTab db={db} client={client} writable={can('write')} focus={q.concept} /> : null}
      {tab === 'offers' ? <OffersTab db={db} client={client} can={can} offerId={q.offer} /> : null}
      {tab === 'work' ? <WorkTab db={db} client={client} /> : null}
      {tab === 'notes' ? <NotesTab db={db} client={client} writable={can('write')} session={session} /> : null}
      {tab === 'settings' ? <SettingsTab db={db} client={client} writable={can('write')} session={session} /> : null}
    </div>
  )
}
