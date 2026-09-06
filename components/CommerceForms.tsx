'use client'
import { useActionState, useState } from 'react'
import { saveClientSettings, saveCommerceConnection, replayCommerceDelivery, type CommerceState } from '@/app/admin/clients/commerce-actions'
import { ClientSettingsFields, FIELD } from './ClientSettingsFields'
import type { Organization } from '@/lib/types'
const BUTTON = 'rounded bg-[var(--color-accent)] px-3 py-2 text-sm font-medium text-white hover:bg-[#0f443d] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] focus:ring-offset-2 disabled:opacity-60'
function Feedback({ state }: { state: CommerceState | null }) { return state ? <p role={state.error ? 'alert' : 'status'} className={`mt-3 text-sm ${state.error ? 'text-red-700' : 'text-emerald-800'}`}>{state.error ?? state.success}</p> : null }
export function ClientSettingsForm({ org }: { org: Organization }) {
  const [state, action, pending] = useActionState(saveClientSettings, null)
  return <form action={action}><input type="hidden" name="org" value={org.slug}/><fieldset disabled={pending} className="space-y-4"><legend className="mb-4 text-sm font-medium">Client settings</legend><ClientSettingsFields org={org}/><button className={BUTTON}>{pending ? 'Saving…' : 'Save settings'}</button></fieldset><Feedback state={state}/></form>
}

export interface CommerceConnectionView { id: string; provider: 'stripe' | 'direct'; name: string; source_url: string; enabled: boolean; livemode: boolean; consent_notice_verified: boolean }

/**
 * Everything the shop's developer needs, in one block they can copy.
 *
 * Shown once, straight after a direct connection is created, because the
 * signing secret is stored encrypted and cannot be read back. The alternative —
 * telling an operator to go and find four separate values — is where onboarding
 * actually goes wrong.
 */
function DirectHandoff({ endpoint, secret }: { endpoint: string; secret: string }) {
  const body = `POST ${endpoint}
x-ca-signature: t=<unix seconds>,v1=<hex>
  HMAC-SHA256 of \`\${t}.\${body}\` using the signing secret below.

Signing secret: ${secret}

{
  "order_id": "ORD-2026-0042",
  "event_id": "ORD-2026-0042",
  "amount_minor": 2990,
  "currency": "BGN",
  "occurred_at": "2026-09-07T11:20:00.000Z",
  "consent_marketing": true,
  "livemode": true,
  "user_data": { "em": "<sha256>", "ph": "<sha256>", "fbp": "fb.1…", "fbc": "fb.1…" }
}

Notes for the shop's developer:
- Send one request per paid order, whatever the payment method.
- em/ph must arrive already SHA-256 hashed. fbp/fbc must not be hashed.
- event_id must be the shop's own order id, the same value it sends to Meta.
  Both systems may then run at once and Meta still counts one sale.
- amount_minor is an integer: 2990 means 29.90.
- Cash on delivery counts at dispatch, not at order creation.`
  return <div className="space-y-2 rounded border border-emerald-300 bg-emerald-50 p-4">
    <p className="text-sm font-medium text-emerald-900">Send this to the shop’s developer</p>
    <p className="text-sm text-emerald-900">The signing secret appears once. If it is lost, rotate it below rather than creating a second connection.</p>
    <textarea readOnly rows={12} value={body} onFocus={(e) => e.currentTarget.select()} className="w-full rounded border border-emerald-300 bg-white p-3 font-mono text-xs"/>
  </div>
}

export function CommerceConnectionForm({ slug, connection, newConnectionId, webhookBase }: { slug: string; connection?: CommerceConnectionView; newConnectionId?: string; webhookBase?: string }) {
  const [state, action, pending] = useActionState(saveCommerceConnection, null)
  // The connector is fixed once created: it decides how orders are signed.
  const [provider, setProvider] = useState<'stripe' | 'direct'>(connection?.provider ?? 'direct')
  const [enabled, setEnabled] = useState(connection?.enabled ?? false)
  const [livemode, setLivemode] = useState(connection?.livemode ?? false)
  const kind = connection?.provider ?? provider
  const endpoint = `${webhookBase ?? ''}/api/v1/commerce/${connection?.id ?? newConnectionId ?? ''}`

  return <form action={action} className="space-y-3"><input type="hidden" name="org" value={slug}/><input type="hidden" name="connection_id" value={connection?.id ?? ''}/><input type="hidden" name="new_connection_id" value={newConnectionId ?? ''}/>
    <fieldset disabled={pending} className="grid gap-4"><legend className="mb-3 text-sm font-medium">{connection ? connection.name : 'Add an order source'}</legend>

      {/* One plain question instead of asking the operator to know the
          difference between two connectors. The wrong answer here is the
          expensive one: Stripe-only silently drops cash on delivery. */}
      {!connection ? <div className="grid gap-2">
        <p className="text-sm font-medium">How does this shop take payments?</p>
        <label className="flex items-start gap-2 text-sm"><input type="radio" name="provider" value="direct" checked={provider === 'direct'} onChange={() => setProvider('direct')}/>
          <span><strong>Card and other methods</strong> — cash on delivery, bank transfer, anything the shop itself confirms. The shop’s backend reports each paid order. <em>Choose this if unsure.</em></span></label>
        <label className="flex items-start gap-2 text-sm"><input type="radio" name="provider" value="stripe" checked={provider === 'stripe'} onChange={() => setProvider('stripe')}/>
          <span><strong>Card only, through Stripe Checkout</strong> — Stripe sends the orders. Any sale paid another way will be missing.</span></label>
        {provider === 'stripe' ? <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          Only Stripe card payments will be counted. If this shop also takes cash on delivery, Meta will learn that card buyers convert and others do not, and will bid on the payment method rather than the customer.
        </p> : null}
      </div> : <p className="text-sm text-[var(--color-muted)]">{kind === 'direct' ? 'The shop’s backend reports its own paid orders.' : 'Stripe sends the orders.'}</p>}

      <label className="grid gap-1 text-sm">Connection name<input name="name" required maxLength={120} defaultValue={connection?.name ?? (kind === 'direct' ? 'Shop orders' : 'Stripe Checkout')} className={FIELD}/></label>
      <label className="grid gap-1 text-sm">Store URL<input name="source_url" type="url" required defaultValue={connection?.source_url} placeholder="https://store.example.com" className={FIELD}/></label>

      {kind === 'stripe' ? <>
        <p className="break-all text-sm">Register this URL in the shop’s Stripe account for <code>checkout.session.completed</code> and <code>checkout.session.async_payment_succeeded</code>, then paste the signing secret Stripe gives you: <code>{endpoint}</code></p>
        <label className="grid gap-1 text-sm">Stripe signing secret{connection ? ' (leave blank to keep it)' : ''}<input name="signing_secret" type="password" autoComplete="off" required={!connection} placeholder="whsec_…" className={FIELD}/></label>
      </> : connection ? <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="rotate_secret"/>Issue a new signing secret (the current one stops working immediately)</label>
        : <p className="text-sm text-[var(--color-muted)]">Nothing to paste: the endpoint and signing secret are generated when you save, and shown once.</p>}

      {!connection ? <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="livemode" checked={livemode} onChange={(e) => setLivemode(e.target.checked)}/>Real payments (leave unchecked to rehearse with test payments)</label>
        : <p className="text-sm">{connection.livemode ? 'Real payments' : 'Test payments'}</p>}

      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="consent_notice_verified" defaultChecked={connection?.consent_notice_verified}/>
        <span>The shop’s checkout asks buyers to agree to their data being used for advertising measurement, and I have read that notice. Orders without a buyer’s consent are recorded but never sent.</span></label>

      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="enabled" checked={enabled} onChange={(e) => setEnabled(e.target.checked)}/>Accept orders from this source</label>

      {/* The go-live attestation appears only when it applies, rather than
          sitting in the list on day one asking to be ignored. */}
      {enabled && (connection?.livemode ?? livemode) ? <label className="flex items-start gap-2 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"><input type="checkbox" name="activation_verified"/>
        <span>Going live: Meta Test Events passed, and any other system already sending Purchase for this shop is either switched off or sends the same event ID.</span></label> : null}

      <button className={`${BUTTON} w-fit`}>{pending ? 'Saving…' : connection ? 'Save changes' : 'Create connection'}</button>
    </fieldset>
    <Feedback state={state}/>
    {state?.secret ? <DirectHandoff endpoint={`${webhookBase ?? ''}/api/v1/commerce/${state.connectionId ?? connection?.id ?? newConnectionId ?? ''}`} secret={state.secret}/> : null}
  </form>
}

export function ReplayCommerceForm({ slug, deliveryId }: { slug: string; deliveryId: string }) {
  const [state, action, pending] = useActionState(replayCommerceDelivery, null)
  return <form action={action}><input type="hidden" name="org" value={slug}/><input type="hidden" name="delivery_id" value={deliveryId}/><button className={BUTTON} disabled={pending}>{pending ? 'Queuing…' : 'Replay'}</button><Feedback state={state}/></form>
}
