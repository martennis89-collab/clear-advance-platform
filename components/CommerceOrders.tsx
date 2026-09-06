import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Organization } from '@/lib/types'
import { ReplayCommerceForm } from './CommerceForms'

export async function CommerceOrders({ org, admin = false }: { org: Organization; admin?: boolean }) {
  const db = await createSupabaseServerClient()
  const { data: orders, error } = await db.from('commerce_orders')
    .select('id, provider_order_id, amount_minor, currency, currency_exponent, occurred_at, created_at, quarantine_reason, consent_marketing, tracking_events(id, event_deliveries(id, status, permanent_failure, last_error, attempts)), commerce_order_voids(id)')
    .eq('organization_id', org.id).order('created_at', { ascending: false }).limit(100)
  const en = admin || org.locale === 'en'
  const t = (english: string, bg: string) => en ? english : bg
  if (error) return <p role="alert">{t('Orders could not be loaded. Please refresh.', 'Поръчките не могат да бъдат заредени. Обновете страницата.')}</p>
  return <section className="space-y-3"><h2 className="text-base font-medium">{t('Received purchases', 'Получени покупки')}</h2>
    <p className="text-sm text-[var(--color-muted)]">{t('Latest 100 verified payment records. Values keep the original payment currency.', 'Последните 100 потвърдени плащания. Стойностите са в оригиналната валута.')}</p>
    {!orders?.length ? <p className="rounded border border-[var(--color-line)] p-5 text-sm">{t('No purchases received yet. Complete a paid Stripe Checkout session after registering the connection webhook.', 'Все още няма покупки. Завършете плащане в Stripe Checkout след настройване на връзката.')}</p> :
    <div className="overflow-x-auto rounded border border-[var(--color-line)]"><table className="w-full min-w-[40rem] text-left text-sm"><thead className="bg-[var(--color-page)]"><tr>{[t('Order', 'Поръчка'), t('Payment time', 'Време на плащане'), t('Value', 'Стойност'), t('Delivery', 'Изпращане')].map(label => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}</tr></thead><tbody>
      {orders.map(order => {
        const event = order.tracking_events?.[0]
        const delivery = event?.event_deliveries?.[0]
        const voided = Boolean(order.commerce_order_voids?.length)
        const status = voided ? t('Voided', 'Анулирана') : order.quarantine_reason ? t(`Needs review: ${order.quarantine_reason}`, `За проверка: ${order.quarantine_reason}`)
          : !order.consent_marketing ? t('Not sent: no consent', 'Не е изпратена: няма съгласие')
          : delivery?.permanent_failure ? t('Failed · action required', 'Неуспешно · нужна е намеса')
          : delivery?.status === 'delivered' ? t('Delivered', 'Изпратена')
          : delivery?.status === 'failed' ? t('Retry scheduled', 'Предстои повторен опит')
          : delivery?.status === 'skipped_no_integration' ? t('Connection paused', 'Връзката е спряна')
          : delivery?.status === 'skipped_no_consent' ? t('Not sent: consent withdrawn', 'Не е изпратена: оттеглено съгласие') : t('Queued', 'На опашката')
        const replayable = admin && delivery && ['failed','skipped_no_integration'].includes(delivery.status) && !voided && order.consent_marketing && Date.now() - new Date(order.occurred_at).getTime() < 7 * 86400_000
        return <tr key={order.id} className="border-t border-[var(--color-line)] align-top"><td className="max-w-64 break-all px-4 py-3 font-mono text-xs">{order.provider_order_id}</td><td className="px-4 py-3">{new Intl.DateTimeFormat(en ? 'en-GB' : 'bg-BG', { timeZone: org.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(order.occurred_at))}</td><td className="whitespace-nowrap px-4 py-3 tabular-nums">{new Intl.NumberFormat(en ? 'en-GB' : 'bg-BG', { style: 'currency', currency: order.currency }).format(Number(order.amount_minor) / 10 ** order.currency_exponent)}</td><td className="space-y-2 px-4 py-3"><p>{status}</p>{admin && delivery?.last_error ? <p className="max-w-sm text-xs text-red-700">{delivery.last_error}</p> : null}{replayable ? <ReplayCommerceForm slug={org.slug} deliveryId={delivery.id}/> : null}</td></tr>
      })}
    </tbody></table></div>}
  </section>
}
