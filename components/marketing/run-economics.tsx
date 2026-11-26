'use client'

import { useState } from 'react'
import { saveModel } from '@/app/marketing/economics/actions'
import { economics, scenario, type EconomicsInputs, type EconomicsOutputs } from '@/lib/marketing/economics'
import { fmtCount, fmtMoney, fmtRate } from '@/lib/marketing/metrics'

/**
 * The commercial economics calculator. Interactive because its whole use is
 * changing one assumption and watching what follows; the arithmetic is
 * lib/marketing/economics.ts and nothing is computed anywhere else.
 *
 * Every number under the inputs is a forecast from those inputs. Where the
 * client has real figures they are shown in their own column, labelled as
 * actual, and are never mixed into the forecast.
 */

const INPUT = 'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2.5 py-1.5 text-sm tabular-nums outline-none focus:border-[var(--color-accent)]'
const TH = 'whitespace-nowrap border-b border-[var(--color-line)] px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]'
const TD = 'border-b border-[var(--color-line)] px-3 py-2 align-top tabular-nums'

type Key = keyof EconomicsInputs
const FIELDS: { key: Key; label: string; kind: 'money' | 'rate'; hint: string; group: string }[] = [
  { key: 'adBudget', label: 'Monthly ad budget', kind: 'money', hint: 'paid to the ad platform', group: 'Costs' },
  { key: 'retainer', label: 'Agency retainer', kind: 'money', hint: 'per month', group: 'Costs' },
  { key: 'feePerBooking', label: 'Agency fee per booking', kind: 'money', hint: 'per booked consultation', group: 'Costs' },
  { key: 'otherFees', label: 'Other agency fees', kind: 'money', hint: 'per month', group: 'Costs' },
  { key: 'otherCosts', label: 'Other marketing costs', kind: 'money', hint: 'production, tools; per month', group: 'Costs' },
  { key: 'costPerLead', label: 'Cost per enquiry', kind: 'money', hint: 'ad spend per enquiry', group: 'Funnel assumptions' },
  { key: 'contactRate', label: 'Contact rate', kind: 'rate', hint: 'contacted, of enquiries', group: 'Funnel assumptions' },
  { key: 'qualificationRate', label: 'Qualification rate', kind: 'rate', hint: 'qualified, of enquiries', group: 'Funnel assumptions' },
  { key: 'bookingRate', label: 'Enquiry-to-booking rate', kind: 'rate', hint: 'booked, of enquiries', group: 'Funnel assumptions' },
  { key: 'attendanceRate', label: 'Attendance rate', kind: 'rate', hint: 'attended, of booked', group: 'Funnel assumptions' },
  { key: 'acceptanceRate', label: 'Consultation-to-treatment rate', kind: 'rate', hint: 'accepted, of attended', group: 'Funnel assumptions' },
  { key: 'avgTreatmentValue', label: 'Average treatment value', kind: 'money', hint: 'contracted, per treatment', group: 'Treatment value' },
  { key: 'contributionMargin', label: 'Contribution margin', kind: 'rate', hint: "share of value left after the clinic's cost of delivering it", group: 'Treatment value' },
  { key: 'collectionRate', label: 'Collection rate', kind: 'rate', hint: 'share of contracted value collected in the period', group: 'Treatment value' },
]

const show = (key: Key, value: number): string => {
  const field = FIELDS.find((f) => f.key === key)!
  return String(field.kind === 'rate' ? Math.round(value * 1000) / 10 : value)
}

export interface ActualFigure { key: string; label: string; value: number | null; unit: 'money' | 'rate'; forecastKey: Key | 'adCostPerStart' | 'totalCostPerStart' }

export function EconomicsCalculator({ initial, currency, clientId, clientName, canSave, actual, actualNote, modelName }: {
  initial: EconomicsInputs; currency: string; clientId: string | null; clientName: string | null; canSave: boolean
  actual: ActualFigure[] | null; actualNote: string | null; modelName: string | null
}) {
  const [raw, setRaw] = useState<Record<Key, string>>(() => Object.fromEntries(FIELDS.map((f) => [f.key, show(f.key, initial[f.key])])) as Record<Key, string>)
  const inputs = Object.fromEntries(FIELDS.map((f) => {
    const n = Number(raw[f.key].replace(',', '.'))
    const value = Number.isFinite(n) && n >= 0 ? n : 0
    return [f.key, f.kind === 'rate' ? Math.min(value, 100) / 100 : value]
  })) as unknown as EconomicsInputs

  const cases = (['conservative', 'expected', 'optimistic'] as const).map((kind) => {
    const i = scenario(inputs, kind)
    return { kind, inputs: i, out: economics(i) }
  })
  const money = (v: number | null | undefined) => fmtMoney(v, currency)
  const rows: { label: string; of: string; cell: (o: EconomicsOutputs, i: EconomicsInputs) => string; strong?: boolean }[] = [
    { label: 'Cost per enquiry (assumed)', of: 'input; moved one step in the other cases', cell: (_o, i) => money(i.costPerLead) },
    { label: 'Enquiries', of: 'ad budget over cost per enquiry', cell: (o) => fmtCount(o.leads) },
    { label: 'Contacted', of: 'enquiries times contact rate', cell: (o) => fmtCount(o.contacted) },
    { label: 'Qualified', of: 'enquiries times qualification rate', cell: (o) => fmtCount(o.qualified) },
    { label: 'Bookings', of: 'enquiries times booking rate', cell: (o) => o.bookings.toFixed(1) },
    { label: 'Attended', of: 'bookings times attendance rate', cell: (o) => o.attended.toFixed(1) },
    { label: 'Treatments started', of: 'attended times consultation-to-treatment rate', cell: (o) => o.starts.toFixed(1), strong: true },
    { label: 'Agency fees', of: 'retainer + other fees + fee per booking times bookings', cell: (o) => money(o.agencyFees) },
    { label: 'Total marketing cost', of: 'ad budget + agency fees + other costs', cell: (o) => money(o.totalMarketingCost), strong: true },
    { label: 'Advertising cost per treatment', of: 'ad budget per treatment started', cell: (o) => money(o.adCostPerStart) },
    { label: 'Total marketing cost per treatment', of: 'total marketing cost per treatment started', cell: (o) => money(o.totalCostPerStart), strong: true },
    { label: 'Contracted revenue', of: 'treatments times average value; contracted, not collected', cell: (o) => money(o.contractedRevenue) },
    { label: 'Collected revenue', of: 'contracted revenue times collection rate', cell: (o) => money(o.collectedRevenue) },
    { label: 'Treatment contribution', of: 'contracted revenue times contribution margin', cell: (o) => money(o.treatmentContribution) },
    { label: 'Contribution after marketing', of: 'treatment contribution minus total marketing cost', cell: (o) => money(o.contributionAfterMarketing), strong: true },
    { label: 'Break-even cost per treatment', of: 'the most that can be spent in total to win one treatment', cell: (o) => money(o.breakEvenCostPerStart) },
    { label: 'Break-even treatments', of: 'treatments needed for contribution to cover marketing cost', cell: (o) => (o.breakEvenStarts === null ? '—' : o.breakEvenStarts.toFixed(1)) },
    { label: 'Break-even enquiry-to-treatment rate', of: 'break-even treatments as a share of enquiries', cell: (o) => fmtRate(o.breakEvenLeadToStart) },
  ]
  const expected = cases[1].out
  const forecastOf = (a: ActualFigure): number | null =>
    a.forecastKey === 'adCostPerStart' ? expected.adCostPerStart : a.forecastKey === 'totalCostPerStart' ? expected.totalCostPerStart : inputs[a.forecastKey]
  const groups = [...new Set(FIELDS.map((f) => f.group))]

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-4">
        {groups.map((group) => (
          <fieldset key={group} className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3">
            <legend className="px-1 text-xs font-medium text-[var(--color-muted)]">{group}</legend>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              {FIELDS.filter((f) => f.group === group).map((f) => (
                <label key={f.key} className="flex flex-col gap-1 text-sm">
                  <span className="text-xs font-medium text-[var(--color-muted)]">{f.label} ({f.kind === 'rate' ? '%' : currency})</span>
                  <input className={INPUT} inputMode="decimal" value={raw[f.key]} onChange={(e) => setRaw({ ...raw, [f.key]: e.target.value })} />
                  <span className="text-[11px] leading-4 text-[var(--color-muted)]">{f.hint}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>

      <section className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]" aria-live="polite">
        <header className="border-b border-[var(--color-line)] px-4 py-2.5">
          <h2 className="text-sm font-medium">Forecast from your assumptions — not a result and not a guarantee</h2>
          <p className="text-xs text-[var(--color-muted)]">One month. The conservative and optimistic cases move every rate by 20% of itself, and the cost per enquiry the other way. Volumes are fractional on purpose: 0.7 of a treatment means &ldquo;probably none this month&rdquo;.</p>
        </header>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead><tr><th className={TH}>Figure</th><th className={TH}>Conservative</th><th className={TH}>Expected</th><th className={TH}>Optimistic</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <th scope="row" className={`${TD} min-w-48 text-left font-normal`}><span className={r.strong ? 'font-medium' : ''}>{r.label}</span><span className="block text-[11px] leading-4 text-[var(--color-muted)]">{r.of}</span></th>
                  {cases.map((c) => <td key={c.kind} className={`${TD} ${r.strong ? 'font-medium' : ''}`}>{r.cell(c.out, c.inputs)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {actual ? (
        <section className="rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
          <header className="border-b border-[var(--color-line)] px-4 py-2.5">
            <h2 className="text-sm font-medium">Actual, last 90 days, beside the expected case{clientName ? ` — ${clientName}` : ''}</h2>
            {actualNote ? <p className="text-xs text-amber-900">{actualNote}</p> : null}
          </header>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead><tr><th className={TH}>Figure</th><th className={TH}>Actual (measured)</th><th className={TH}>Forecast (assumed)</th></tr></thead>
              <tbody>
                {actual.map((a) => (
                  <tr key={a.key}>
                    <th scope="row" className={`${TD} text-left font-normal`}>{a.label}</th>
                    <td className={TD}>{a.unit === 'money' ? money(a.value) : fmtRate(a.value)}</td>
                    <td className={TD}>{a.unit === 'money' ? money(forecastOf(a)) : fmtRate(forecastOf(a))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-2.5 text-xs leading-5 text-[var(--color-muted)]">&ldquo;—&rdquo; means there is not enough data to compute the figure, not that it is zero. The actual column is ninety days; the forecast is one month, so compare rates and unit costs, not volumes.</p>
        </section>
      ) : null}

      {canSave ? (
        <form action={saveModel} className="flex flex-wrap items-end gap-3 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3">
          <input type="hidden" name="client_id" value={clientId ?? ''} />
          <input type="hidden" name="inputs" value={JSON.stringify(inputs)} />
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs font-medium text-[var(--color-muted)]">Save these assumptions as</span>
            <input name="name" required maxLength={80} defaultValue={modelName ?? ''} placeholder="Invisalign, spring plan" className={`${INPUT} w-64`} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs font-medium text-[var(--color-muted)]">These inputs are the</span>
            <select name="scenario" defaultValue="expected" className={INPUT}>
              <option value="expected">Expected case</option><option value="conservative">Conservative case</option><option value="optimistic">Optimistic case</option><option value="custom">Custom case</option>
            </select>
          </label>
          <button type="submit" className="inline-flex items-center justify-center rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-1.5 text-sm hover:border-[var(--color-ink)]">Save model{clientName ? ` for ${clientName}` : ''}</button>
        </form>
      ) : null}
    </div>
  )
}
