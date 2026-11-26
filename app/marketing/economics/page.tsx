import Link from 'next/link'
import { EconomicsCalculator, type ActualFigure } from '@/components/marketing/run-economics'
import { BUTTON, BUTTON_DANGER, Caveat, Empty, Field, INPUT, LINK, Notice, PageHeader, Panel, TABLE, TABLE_WRAP, TD, TH, Tag, fmtDate } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { DEFAULT_INPUTS, type EconomicsInputs } from '@/lib/marketing/economics'
import { addDays, loadClientPerformance } from '@/lib/marketing/funnel'
import { maturityNote } from '@/lib/marketing/metrics'
import { list } from '@/lib/marketing/service'
import type { Client } from '@/lib/marketing/types'
import { UUID } from '../campaigns/plan'
import { deleteModel } from './actions'

export const dynamic = 'force-dynamic'

interface Model { id: string; client_id: string | null; name: string; scenario: string; inputs: Partial<EconomicsInputs>; created_at: string }

/**
 * What a budget should produce if the funnel behaves as assumed, and what it
 * has to produce to pay for itself. A planning tool for conversations with a
 * clinic. Its outputs are forecasts and are labelled so on every surface;
 * measured figures, where the client has them, sit in their own column.
 */
export default async function EconomicsPage({ searchParams }: { searchParams: Promise<{ client?: string; model?: string; error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can } = await requireMarketing()
  const today = new Date().toISOString().slice(0, 10)

  const [clients, models] = await Promise.all([
    list<Client>(db.from('mkt_clients').select('*').neq('status', 'archived').order('name'), 'clients'),
    list<Model>(db.from('mkt_commercial_models').select('*').order('created_at', { ascending: false }).limit(200), 'models'),
  ])
  const model = q.model && UUID.test(q.model) ? models.find((m) => m.id === q.model) ?? null : null
  // A saved model opens for the client it was saved for, whatever the URL says.
  const client = (model?.client_id ? clients.find((c) => c.id === model.client_id) : clients.find((c) => c.code === q.client)) ?? null

  const number = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback)
  const fromClient: EconomicsInputs = client
    ? { ...DEFAULT_INPUTS, adBudget: number(client.monthly_budget === null ? null : Number(client.monthly_budget), DEFAULT_INPUTS.adBudget), retainer: Number(client.retainer ?? 0), feePerBooking: Number(client.fee_per_booking ?? 0) }
    : DEFAULT_INPUTS
  const initial = model
    ? (Object.fromEntries(Object.entries(DEFAULT_INPUTS).map(([key, fallback]) => [key, number(model.inputs?.[key as keyof EconomicsInputs], fallback)])) as unknown as EconomicsInputs)
    : fromClient

  let actual: ActualFigure[] | null = null
  let actualNote: string | null = null
  let noActual: string | null = null
  if (client) {
    const from = addDays(today, -89)
    const p = await loadClientPerformance(db, client, from, today)
    if (!p.hasCrm) noActual = p.crm === 'not_linked' ? 'No CRM is linked to this client, so there are no measured rates to set beside the forecast.' : 'The CRM counts could not be read just now.'
    else if (!p.outcomes?.leads && !p.rows.length) noActual = 'There is no delivery data and no enquiry on file for the last 90 days, so there is nothing measured to set beside the forecast.'
    else {
      const m = p.metrics
      actual = [
        { key: 'cpl', label: 'Cost per enquiry (ad spend per enquiry)', value: m.cpl, unit: 'money', forecastKey: 'costPerLead' },
        { key: 'contact', label: 'Contact rate (contacted, of enquiries)', value: m.contact_rate, unit: 'rate', forecastKey: 'contactRate' },
        { key: 'qual', label: 'Qualification rate (qualified, of enquiries)', value: m.qualification_rate, unit: 'rate', forecastKey: 'qualificationRate' },
        { key: 'book', label: 'Enquiry-to-booking rate (booked, of enquiries)', value: m.booking_rate, unit: 'rate', forecastKey: 'bookingRate' },
        { key: 'attend', label: 'Attendance rate (attended, of booked)', value: m.attendance_rate, unit: 'rate', forecastKey: 'attendanceRate' },
        { key: 'accept', label: 'Consultation-to-treatment rate (accepted, of attended)', value: m.acceptance_rate, unit: 'rate', forecastKey: 'acceptanceRate' },
        { key: 'cps_ads', label: 'Advertising cost per treatment', value: m.cps_ads, unit: 'money', forecastKey: 'adCostPerStart' },
        { key: 'cps_total', label: `Total marketing cost per treatment${p.fees ? (client.commercial_confirmed ? '' : ' (unconfirmed terms)') : ' (no commercial terms on file)'}`, value: p.fees ? m.cps_total : null, unit: 'money', forecastKey: 'totalCostPerStart' },
      ]
      actualNote = [
        `${fmtDate(from)} to ${fmtDate(today)}: ${p.outcomes?.leads ?? 0} enquiries, ${p.outcomes?.won ?? 0} accepted treatments.`,
        maturityNote(today, today),
        p.rows.length ? null : 'No delivery data is on file for the period, so the cost figures are not available.',
      ].filter(Boolean).join(' ')
    }
  }
  const shown = client ? models.filter((m) => m.client_id === client.id) : models
  const clientOf = new Map(clients.map((c) => [c.id, c]))
  const here = `/marketing/economics${client ? `?client=${client.code}` : ''}`

  return (
    <>
      <PageHeader
        title="Economics"
        lead="A calculator for the commercial case: budget, funnel assumptions and treatment value in; volumes, cost per treatment and break-even out."
        crumbs={[['Marketing OS', '/marketing']]}
      />
      <Notice error={q.error} ok={q.ok} />

      <form method="get" className="flex flex-wrap items-end gap-3">
        <Field label="Client" hint="Loads the client's budget, retainer and fee per booking.">
          <select name="client" defaultValue={client?.code ?? ''} className={INPUT}>
            <option value="">No client (blank calculator)</option>
            {clients.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
          </select>
        </Field>
        <button type="submit" className={BUTTON}>Load</button>
      </form>

      {model ? <p className="text-sm">Loaded model <strong className="font-medium">{model.name}</strong> <Tag>{model.scenario} case</Tag> saved {fmtDate(model.created_at)}. <Link href={here} className={LINK}>Start from the client&apos;s terms instead</Link></p> : null}
      {client && !model && !client.commercial_confirmed && (client.retainer !== null || client.fee_per_booking !== null) ? (
        <Caveat>The retainer and fee per booking loaded for {client.name} are on file as unconfirmed. Check them with whoever agreed the terms before showing this to the clinic.</Caveat>
      ) : null}
      {noActual ? <Caveat>{noActual}</Caveat> : null}

      {/* Keyed so that loading another client or model starts the inputs afresh. */}
      <EconomicsCalculator
        key={`${client?.id ?? 'none'}:${model?.id ?? 'none'}`}
        initial={initial} currency={client?.currency ?? 'EUR'} clientId={client?.id ?? null} clientName={client?.name ?? null}
        canSave={can('write')} actual={actual} actualNote={actualNote} modelName={model?.name ?? null}
      />

      <Panel title="Saved models" note={client ? `For ${client.name}.` : 'All clients.'}>
        {shown.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Model</th><th className={TH}>Client</th><th className={TH}>Case</th><th className={TH}>Saved</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {shown.map((m) => {
                  const c = m.client_id ? clientOf.get(m.client_id) : undefined
                  return (
                    <tr key={m.id}>
                      <td className={TD}><Link href={`/marketing/economics?${c ? `client=${c.code}&` : ''}model=${m.id}`} className={LINK} aria-current={m.id === model?.id ? 'true' : undefined}>{m.name}</Link></td>
                      <td className={TD}>{c?.name ?? (m.client_id ? 'Archived client' : '—')}</td>
                      <td className={TD}>{m.scenario}</td>
                      <td className={`${TD} whitespace-nowrap`}>{fmtDate(m.created_at)}</td>
                      <td className={TD}>
                        {can('write') ? (
                          <form action={deleteModel}>
                            <input type="hidden" name="id" value={m.id} />
                            <input type="hidden" name="back" value={here} />
                            <button type="submit" className={BUTTON_DANGER}>Delete</button>
                          </form>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No saved model{client ? ` for ${client.name}` : ''} yet. Set the assumptions above and save them under a name to come back to them.</Empty>
        )}
        <p className="mt-3 text-xs leading-5 text-[var(--color-muted)]">A model stores assumptions only. Its forecast is recomputed each time it is opened.</p>
      </Panel>
    </>
  )
}
