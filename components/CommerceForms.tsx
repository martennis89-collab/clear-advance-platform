'use client'
import { useActionState } from 'react'
import { saveClientSettings, saveCommerceConnection, replayCommerceDelivery, type CommerceState } from '@/app/admin/clients/commerce-actions'
import { ClientSettingsFields, FIELD } from './ClientSettingsFields'
import type { Organization } from '@/lib/types'
const BUTTON = 'rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white hover:bg-[#0f443d] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] focus:ring-offset-2 disabled:opacity-60'
function Feedback({ state }: { state: CommerceState | null }) { return state ? <p role={state.error ? 'alert' : 'status'} className={`mt-3 text-sm ${state.error ? 'text-red-700' : 'text-emerald-800'}`}>{state.error ?? state.success}</p> : null }
export function ClientSettingsForm({ org }: { org: Organization }) {
  const [state, action, pending] = useActionState(saveClientSettings, null)
  return <form action={action}><input type="hidden" name="org" value={org.slug}/><fieldset disabled={pending} className="space-y-4"><legend className="mb-4 text-sm font-medium">Client settings</legend><ClientSettingsFields org={org}/><button className={BUTTON}>{pending ? 'Saving…' : 'Save settings'}</button></fieldset><Feedback state={state}/></form>
}
export interface CommerceConnectionView { id: string; name: string; source_url: string; enabled: boolean; livemode: boolean; consent_notice_verified: boolean }
export function CommerceConnectionForm({ slug, connection, newConnectionId, webhookBase }: { slug: string; connection?: CommerceConnectionView; newConnectionId?: string; webhookBase?: string }) {
  const [state, action, pending] = useActionState(saveCommerceConnection, null)
  return <form action={action} className="space-y-3"><input type="hidden" name="org" value={slug}/><input type="hidden" name="connection_id" value={connection?.id ?? ''}/><input type="hidden" name="new_connection_id" value={newConnectionId ?? ''}/>
    <fieldset disabled={pending} className="grid gap-3"><legend className="mb-3 text-sm font-medium">{connection ? connection.name : 'Connect Stripe'}</legend>
      {!connection && newConnectionId ? <p className="break-all text-sm">First register this URL in Stripe, then paste its signing secret below: <code>{webhookBase}/api/v1/commerce/{newConnectionId}</code></p> : null}
      <label className="grid gap-1 text-sm">Connection name<input name="name" required maxLength={120} defaultValue={connection?.name ?? 'Stripe Checkout'} className={FIELD}/></label>
      <label className="grid gap-1 text-sm">Store URL<input name="source_url" type="url" required defaultValue={connection?.source_url} placeholder="https://store.example.com" className={FIELD}/></label>
      <label className="grid gap-1 text-sm">Stripe signing secret{connection ? ' (leave blank to keep it)' : ''}<input name="signing_secret" type="password" autoComplete="off" required={!connection} placeholder="whsec_…" className={FIELD}/></label>
      {!connection ? <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="livemode"/>Live Stripe payments (leave unchecked for Stripe test payments)</label> : <p className="text-sm">{connection.livemode ? 'Live Stripe payments' : 'Stripe test payments'}</p>}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="consent_notice_verified" defaultChecked={connection?.consent_notice_verified}/>I verified that the Checkout opt-in notice covers sharing customer data for advertising measurement. Only opted-in purchases may send.</label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={connection?.enabled}/>Accept signed payment webhooks</label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="activation_verified"/>For live activation: cutover checks and Meta Test Events passed; duplicate server-side Purchase senders are disabled or share event IDs.</label>
      <button className={`${BUTTON} w-fit`}>{pending ? 'Saving…' : 'Save Stripe connection'}</button>
    </fieldset><Feedback state={state}/>
  </form>
}
export function ReplayCommerceForm({ slug, deliveryId }: { slug: string; deliveryId: string }) {
  const [state, action, pending] = useActionState(replayCommerceDelivery, null)
  return <form action={action}><input type="hidden" name="org" value={slug}/><input type="hidden" name="delivery_id" value={deliveryId}/><button className={BUTTON} disabled={pending}>{pending ? 'Queuing…' : 'Replay'}</button><Feedback state={state}/></form>
}
