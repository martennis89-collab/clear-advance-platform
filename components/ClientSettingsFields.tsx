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
  </div>
}
