import Link from 'next/link'
import type { ReactNode } from 'react'
import { Caveat, Field, GRID2, INPUT, TEXTAREA } from '@/components/marketing/ui'
import { REQUIRE_LABELS } from '@/lib/marketing/status'
import type { Client } from '@/lib/marketing/types'
import { BRAND_FIELDS, PROFILE_CHANNELS, PROFILE_CLINICAL, PROFILE_COMMERCIAL, PROFILE_IDENTITY, STEPS, type FieldDef, type OrgRow } from './fields'

/**
 * The inputs of each group of client facts, without a form around them. The
 * onboarding wizard and the profile tab both render these, so a question is
 * asked the same way wherever it is asked.
 */

type Draft = Partial<Client>

export function TextFields({ defs, values, prefix }: { defs: FieldDef[]; values: Record<string, string> | undefined; prefix: string }) {
  return (
    <>
      {defs.map((f) => (
        <Field key={f.key} label={f.label} hint={f.hint} wide={f.long}>
          {f.long
            ? <textarea name={`${prefix}${f.key}`} defaultValue={values?.[f.key] ?? ''} className={TEXTAREA} />
            : <input name={`${prefix}${f.key}`} defaultValue={values?.[f.key] ?? ''} className={INPUT} />}
        </Field>
      ))}
    </>
  )
}

/** Name, code, kind and the organisation link. Only the wizard asks these; afterwards they live in Settings. */
export function IdentityCore({ client, orgs, linkedElsewhere }: { client: Draft | null; orgs: OrgRow[]; linkedElsewhere: string[] }) {
  const free = orgs.filter((o) => !linkedElsewhere.includes(o.id))
  return (
    <>
      <Field label="Clinic name">
        <input name="name" required defaultValue={client?.name ?? ''} className={INPUT} />
      </Field>
      <Field label="Code" hint="2 to 8 capital letters or digits. It goes into every creative name. Leave empty to have one suggested from the name.">
        <input name="code" defaultValue={client?.code ?? ''} pattern="[A-Za-z0-9]{2,8}" maxLength={8} className={`${INPUT} uppercase`} />
      </Field>
      <Field label="Kind">
        <select name="kind" defaultValue={client?.kind ?? 'clinic'} className={INPUT}>
          <option value="clinic">Clinic</option>
          <option value="internal">Internal brand</option>
        </select>
      </Field>
      <Field label="Existing organisation" hint="Links this marketing client to its CRM organisation so enquiry counts can be read. Nothing is created; organisations already linked to another client are not listed.">
        <select name="organization_id" defaultValue={client?.organization_id ?? ''} className={INPUT}>
          <option value="">None</option>
          {free.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </Field>
    </>
  )
}

export function IdentityFields({ client }: { client: Draft | null }) {
  return (
    <>
      <TextFields defs={PROFILE_IDENTITY} values={client?.profile} prefix="p_" />
      <Field label="Currency" hint="Three-letter code. Budgets and fees are in this currency.">
        <input name="currency" defaultValue={client?.currency ?? 'EUR'} pattern="[A-Za-z]{3}" maxLength={3} className={`${INPUT} uppercase`} />
      </Field>
    </>
  )
}

export function BrandFields({ client }: { client: Draft }) {
  return <TextFields defs={BRAND_FIELDS} values={client.brand} prefix="b_" />
}

export function ClinicalFields({ client }: { client: Draft }) {
  return (
    <>
      <TextFields defs={PROFILE_CLINICAL} values={client.profile} prefix="p_" />
      <Field label="Approved claims" hint="What may be said about the clinic and its treatments. Written into every brief." wide>
        <textarea name="approved_claims" defaultValue={client.approved_claims ?? ''} className={TEXTAREA} />
      </Field>
      <Field label="Prohibited claims" hint="What must never be said. Written into every brief." wide>
        <textarea name="prohibited_claims" defaultValue={client.prohibited_claims ?? ''} className={TEXTAREA} />
      </Field>
      <fieldset className="flex flex-col gap-2 sm:col-span-2">
        <legend className="text-xs font-medium text-[var(--color-muted)]">Verified facts</legend>
        <p className="text-xs text-[var(--color-muted)]">
          Tick only what has been checked with the clinic. A concept that needs a fact not ticked here is held for review, with the missing fact named, instead of being offered as ready to use.
        </p>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {Object.entries(REQUIRE_LABELS).map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="fact" value={key} defaultChecked={client.verified_facts?.includes(key)} />
              <span className="first-letter:uppercase">{label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </>
  )
}

const money = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n))

export function CommercialFields({ client }: { client: Draft }) {
  const hasTerms = client.retainer != null || client.fee_per_booking != null || client.monthly_budget != null
  return (
    <>
      {hasTerms && !client.commercial_confirmed ? (
        <div className="sm:col-span-2">
          <Caveat>Known terms — confirm before use. These figures were entered as they were told to us and have not been confirmed with the client. Economics and reports treat them as unconfirmed until the box below is ticked.</Caveat>
        </div>
      ) : null}
      <Field label={`Monthly advertising budget (${client.currency ?? 'EUR'})`}>
        <input name="monthly_budget" inputMode="decimal" defaultValue={money(client.monthly_budget)} className={INPUT} />
      </Field>
      <Field label={`Retainer per month (${client.currency ?? 'EUR'})`}>
        <input name="retainer" inputMode="decimal" defaultValue={money(client.retainer)} className={INPUT} />
      </Field>
      <Field label={`Fee per booked consultation (${client.currency ?? 'EUR'})`}>
        <input name="fee_per_booking" inputMode="decimal" defaultValue={money(client.fee_per_booking)} className={INPUT} />
      </Field>
      <TextFields defs={PROFILE_COMMERCIAL} values={client.profile} prefix="p_" />
      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="commercial_confirmed" defaultChecked={Boolean(client.commercial_confirmed)} className="mt-1" />
        <span>Terms confirmed with the client<span className="block text-xs text-[var(--color-muted)]">Tick only when the budget, retainer and fee above are what the client has agreed to.</span></span>
      </label>
    </>
  )
}

export function ChannelFields({ client }: { client: Draft }) {
  return (
    <>
      <Field label="Meta ad account id" hint="For reference when importing figures. No connection is made from here.">
        <input name="meta_ad_account" defaultValue={client.meta_ad_account ?? ''} className={INPUT} />
      </Field>
      <Field label="Meta page id">
        <input name="meta_page_id" defaultValue={client.meta_page_id ?? ''} className={INPUT} />
      </Field>
      <Field label="Higgsfield project URL" wide>
        <input name="higgsfield_project_url" type="url" defaultValue={client.higgsfield_project_url ?? ''} placeholder="https://" className={INPUT} />
      </Field>
      <TextFields defs={PROFILE_CHANNELS} values={client.profile} prefix="p_" />
    </>
  )
}

export function FormGrid({ children }: { children: ReactNode }) {
  return <div className={GRID2}>{children}</div>
}

/** Where the wizard is. A step already reached is a link; one not reached yet is plain text, so nothing is skipped by accident. */
export function StepIndicator({ current, reached, base }: { current: number; reached: number; base: string | null }) {
  return (
    <nav aria-label="Onboarding steps">
      {/* relative: the scroll box must contain the absolutely positioned sr-only "(saved)" labels, or they widen the page on a phone. */}
      <ol className="relative flex gap-1 overflow-x-auto text-xs">
        {STEPS.map(([n, label]) => {
          const shape = `flex items-center gap-1.5 whitespace-nowrap rounded border px-2 py-1 ${n === current ? 'border-[var(--color-accent)] font-medium text-[var(--color-ink)]' : 'border-[var(--color-line)] text-[var(--color-muted)]'}`
          const inner = <><span className="tabular-nums">{n}</span><span>{label}</span>{n < reached && n !== current ? <span className="sr-only"> (saved)</span> : null}</>
          return (
            <li key={n}>
              {base && n <= reached
                ? <Link href={`${base}?step=${n}`} aria-current={n === current ? 'step' : undefined} className={`${shape} hover:border-[var(--color-ink)]`}>{inner}</Link>
                : <span aria-current={n === current ? 'step' : undefined} className={`${shape} ${n === current ? '' : 'opacity-60'}`}>{inner}</span>}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
