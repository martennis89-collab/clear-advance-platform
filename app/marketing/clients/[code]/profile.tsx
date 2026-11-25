import type { ReactNode } from 'react'
import { BUTTON_PRIMARY, Fact, GRID2, LINK, Panel, Tag } from '@/components/marketing/ui'
import { fmtMoney } from '@/lib/marketing/metrics'
import { REQUIRE_LABELS } from '@/lib/marketing/status'
import type { Client } from '@/lib/marketing/types'
import { saveProfileGroup } from '../actions'
import { BRAND_FIELDS, PROFILE_CHANNELS, PROFILE_CLINICAL, PROFILE_COMMERCIAL, PROFILE_IDENTITY, type FieldDef } from '../fields'
import { BrandFields, ChannelFields, ClinicalFields, CommercialFields, FormGrid, IdentityFields } from '../parts'

const facts = (defs: FieldDef[], values: Record<string, string>) => defs.map((f) => <Fact key={f.key} label={f.label}>{values?.[f.key] ?? ''}</Fact>)

/**
 * What is recorded about the client, in the five groups the wizard asked in.
 * Each group is read first and edited in place; the same inputs as onboarding,
 * saved through the same code.
 */
export function ProfileTab({ client, writable }: { client: Client; writable: boolean }) {
  const Group = ({ id, title, note, children, form }: { id: string; title: string; note?: string; children: ReactNode; form: ReactNode }) => (
    <Panel id={id} title={title} note={note}>
      <dl className={GRID2}>{children}</dl>
      {writable ? (
        <details className="mt-4 border-t border-[var(--color-line)] pt-3">
          <summary className={`cursor-pointer text-sm ${LINK}`}>Edit {title.toLowerCase()}</summary>
          <form action={saveProfileGroup} className="mt-3 flex flex-col gap-4">
            <input type="hidden" name="client_id" value={client.id} />
            <input type="hidden" name="code" value={client.code} />
            <input type="hidden" name="group" value={id} />
            <FormGrid>{form}</FormGrid>
            <div><button type="submit" className={BUTTON_PRIMARY}>Save {title.toLowerCase()}</button></div>
          </form>
        </details>
      ) : null}
    </Panel>
  )
  const unconfirmed = client.commercial_confirmed ? '' : ' (unconfirmed)'
  const amountOf = (n: number | null) => (n === null ? '' : `${fmtMoney(n, client.currency)}${unconfirmed}`)

  return (
    <div className="flex flex-col gap-4">
      <Group id="identity" title="Business" note="Name, code and the organisation link are in Settings." form={<IdentityFields client={client} />}>
        {facts(PROFILE_IDENTITY, client.profile)}
        <Fact label="Currency">{client.currency}</Fact>
      </Group>

      <Group id="brand" title="Brand" note="Written into every brief for this client." form={<BrandFields client={client} />}>
        {facts(BRAND_FIELDS, client.brand)}
      </Group>

      <Group id="clinical" title="Clinical" note="What the clinic can do and what may be said about it." form={<ClinicalFields client={client} />}>
        {facts(PROFILE_CLINICAL, client.profile)}
        <Fact label="Approved claims">{client.approved_claims}</Fact>
        <Fact label="Prohibited claims">{client.prohibited_claims}</Fact>
        <div className="flex flex-col gap-1 sm:col-span-2">
          <dt className="text-xs text-[var(--color-muted)]">Verified facts</dt>
          <dd className="flex flex-wrap gap-1.5">
            {Object.entries(REQUIRE_LABELS).map(([key, label]) => (
              client.verified_facts.includes(key)
                ? <Tag key={key} tone="good">Verified: {label}</Tag>
                : <Tag key={key}>Not verified: {label}</Tag>
            ))}
          </dd>
          <dd className="text-xs text-[var(--color-muted)]">A concept that needs a fact not verified here is held for review, with the missing fact named.</dd>
        </div>
      </Group>

      <Group id="commercial" title="Commercial" note={client.commercial_confirmed ? 'Terms confirmed with the client.' : 'Known terms — confirm before use.'} form={<CommercialFields client={client} />}>
        <Fact label="Monthly advertising budget">{amountOf(client.monthly_budget)}</Fact>
        <Fact label="Retainer per month">{amountOf(client.retainer)}</Fact>
        <Fact label="Fee per booked consultation">{amountOf(client.fee_per_booking)}</Fact>
        <Fact label="Terms confirmed with the client">{client.commercial_confirmed ? 'Yes' : 'No'}</Fact>
        {facts(PROFILE_COMMERCIAL, client.profile)}
      </Group>

      <Group id="channels" title="Channels" note="Identifiers are kept for reference. Nothing here connects to an ad account." form={<ChannelFields client={client} />}>
        <Fact label="Meta ad account id">{client.meta_ad_account}</Fact>
        <Fact label="Meta page id">{client.meta_page_id}</Fact>
        <Fact label="Higgsfield project URL">
          {client.higgsfield_project_url && /^https?:\/\//i.test(client.higgsfield_project_url)
            ? <a href={client.higgsfield_project_url} target="_blank" rel="noreferrer noopener" className={LINK}>{client.higgsfield_project_url}</a>
            : client.higgsfield_project_url}
        </Fact>
        {facts(PROFILE_CHANNELS, client.profile)}
      </Group>
    </div>
  )
}
