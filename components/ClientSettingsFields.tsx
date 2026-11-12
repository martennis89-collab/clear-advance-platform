import type { Organization } from '@/lib/types'
export const FIELD = 'w-full rounded border border-[var(--color-line)] bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]'
export function ClientSettingsFields({ org, onTypeChange }: { org?: Organization; onTypeChange?: (type: string) => void }) {
  return <div className="grid gap-4 sm:grid-cols-2">
    <label className="grid gap-1 text-sm">Client type<select name="client_type" required defaultValue={org?.client_type ?? ''} onChange={e => onTypeChange?.(e.target.value)} className={FIELD}>
      <option value="" disabled>Choose client type</option><option value="lead_generation">Lead generation</option><option value="ecommerce">Ecommerce</option>
    </select></label>
    <label className="grid gap-1 text-sm">Industry<input name="industry" required minLength={2} maxLength={80} defaultValue={org?.industry} placeholder="For example, apparel or dental" className={FIELD}/></label>
    <label className="grid gap-1 text-sm">Client language<select name="locale" required defaultValue={org?.locale ?? ''} className={FIELD}><option value="" disabled>Choose language</option><option value="bg">Български</option><option value="en">English</option></select></label>
    <label className="grid gap-1 text-sm">Default phone country<input name="default_phone_country" required minLength={2} maxLength={2} defaultValue={org?.default_phone_country} placeholder="BG, GB, US…" className={FIELD}/></label>
    <label className="grid gap-1 text-sm">Currency<input name="currency" required maxLength={3} defaultValue={org?.currency} placeholder="EUR, USD…" className={FIELD}/></label>
    <label className="grid gap-1 text-sm">Timezone<input name="timezone" required defaultValue={org?.timezone} placeholder="Europe/Sofia" className={FIELD}/></label>
    <label className="grid gap-1 text-sm sm:col-span-2">Landing page domain
      <input name="domain" inputMode="url" defaultValue={org?.domain ?? ''} placeholder="invisalign.diamondclinic.bg" className={FIELD}/>
      <span className="text-xs text-[var(--color-muted)]">
        The host their landing page is served from. Optional — a client can exist
        before its page does — and editable here at any time, so moving a client to
        a new domain never means a redeploy.
      </span>
    </label>
    <label className="grid gap-1 text-sm sm:col-span-2">New-lead notification
      <input name="notification_email" type="email" defaultValue={org?.notification_email ?? ''} placeholder="reception@diamondclinic.bg" className={FIELD}/>
      <span className="text-xs text-[var(--color-muted)]">
        Where &quot;you have a new lead&quot; is sent, every time one arrives. Leave empty and no
        alert is sent at all — which is how a lead sits unrung for a day. Usually a mailbox
        somebody checks hourly, not the practice&apos;s formal address.
      </span>
    </label>
    <label className="grid gap-1 text-sm sm:col-span-2">Ready-to-book alert
      <input name="booking_alert_email" type="email" defaultValue={org?.booking_alert_email ?? ''} placeholder="reception@diamondclinic.bg" className={FIELD}/>
      <span className="text-xs text-[var(--color-muted)]">
        The clinic&apos;s address. When a lead is first moved to Qualified, this mailbox gets one
        &quot;confirmed lead, call to book&quot; email. Meant for agencies that ring new leads before the
        clinic does: the new-lead notification above goes to whoever rings first, this goes to the
        clinic only once a person has confirmed the patient wants an appointment. Leave empty to send nothing.
      </span>
    </label>
    <label className="grid gap-1 text-sm sm:col-span-2">Patient email sender
      <input name="patient_email_from" defaultValue={org?.patient_email_from ?? ''} placeholder="Diamond Clinic &lt;hello@send.diamondclinic.bg&gt;" className={FIELD}/>
      <span className="text-xs text-[var(--color-muted)]">
        Must be a domain verified in Resend, and it should be the client&apos;s own — a patient
        gave their details to the clinic, not to us. Leave empty to send no patient email at all.
      </span>
    </label>
    <label className="grid gap-1 text-sm sm:col-span-2">Patient reply-to
      <input name="patient_email_reply_to" defaultValue={org?.patient_email_reply_to ?? ''} placeholder="reception@diamondclinic.bg" className={FIELD}/>
      <span className="text-xs text-[var(--color-muted)]">
        Where a patient&apos;s reply lands. Usually a mailbox the clinic actually reads, which is
        rarely the address the sender is verified for.
      </span>
    </label>
    <label className="grid gap-1 text-sm">Meta ad account
      <input name="meta_ad_account_id" inputMode="numeric" defaultValue={org?.meta_ad_account_id ?? ''} placeholder="act_1427308582653753" className={FIELD}/>
      <span className="text-xs text-[var(--color-muted)]">
        Whose campaign spend feeds the monthly report. The agency system user must be assigned
        to this account with &quot;View performance&quot;. Leave empty for no report.
      </span>
    </label>
    <label className="grid gap-1 text-sm">Monthly report recipient
      <input name="report_email" type="email" defaultValue={org?.report_email ?? ''} placeholder="owner@diamondclinic.bg" className={FIELD}/>
      <span className="text-xs text-[var(--color-muted)]">
        One address. Gets the report on the 9th of each month, the day before the invoice.
        Leave empty and the report is on the client&apos;s dashboard only.
      </span>
    </label>
  </div>
}
