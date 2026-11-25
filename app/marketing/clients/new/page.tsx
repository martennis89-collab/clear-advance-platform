import Link from 'next/link'
import { BUTTON, BUTTON_PRIMARY, Notice, PageHeader, Panel } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import { createClient } from '../actions'
import { organisations } from '../load'
import { FormGrid, IdentityCore, IdentityFields, StepIndicator } from '../parts'

export const dynamic = 'force-dynamic'

/**
 * Step 1 of onboarding for a client that does not exist yet. Saving creates
 * the draft, and from then on the wizard lives at the client's own address so
 * it can be left and resumed.
 */
export default async function NewClientPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can } = await requireMarketing()
  const [orgs, linked] = await Promise.all([
    organisations(db),
    list<{ organization_id: string | null }>(db.from('mkt_clients').select('organization_id').not('organization_id', 'is', null), 'linked organisations'),
  ])

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="New client"
        lead="Seven short steps. Each one is saved as a draft when you continue, so you can stop at any point and resume from the client list."
        crumbs={[['Marketing OS', '/marketing'], ['Clients', '/marketing/clients']]}
      />
      <Notice error={q.error} ok={q.ok} />
      <StepIndicator current={1} reached={1} base={null} />
      <Panel title="1. Identity" note="Who the client is and which CRM organisation, if any, it corresponds to.">
        {can('write') ? (
          <form action={createClient} className="flex flex-col gap-4">
            <FormGrid>
              <IdentityCore client={null} orgs={orgs} linkedElsewhere={linked.map((l) => l.organization_id!).filter(Boolean)} />
              <IdentityFields client={null} />
            </FormGrid>
            <div className="flex flex-wrap items-center gap-2">
              <button type="submit" className={BUTTON_PRIMARY}>Save and continue</button>
              <Link href="/marketing/clients" className={BUTTON}>Cancel</Link>
            </div>
          </form>
        ) : (
          <p className="text-sm text-[var(--color-muted)]">Your role can read clients but not create them.</p>
        )}
      </Panel>
    </div>
  )
}
