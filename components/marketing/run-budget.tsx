'use client'

import { useState } from 'react'
import { conceptsForBudget } from '@/lib/marketing/economics'
import { fmtCount, fmtMoney } from '@/lib/marketing/metrics'

/**
 * A planning aid for one campaign's budget. It reads the agency's own table of
 * "how many concepts for how much money" and does the arithmetic.
 *
 * It never tells anyone to spend more. When the clinic could take more
 * consultations than the budget is expected to produce, it says that capacity
 * is not the constraint, and stops there: raising a budget is a conversation
 * with the client, not an output of a calculator.
 */

const INPUT = 'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]'

const num = (raw: string): number | null => {
  const n = Number(raw.replace(',', '.'))
  return raw.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null
}

export function BudgetPlanner({ heuristics, currency, initialMonthly }: { heuristics: { monthly: number; min: number; max: number }[]; currency: string; initialMonthly: number | null }) {
  const [monthlyRaw, setMonthly] = useState(initialMonthly ? String(initialMonthly) : '')
  const [cplRaw, setCpl] = useState('')
  const [rateRaw, setRate] = useState('30')
  const [capacityRaw, setCapacity] = useState('')

  const monthly = num(monthlyRaw)
  const cpl = num(cplRaw)
  const rate = num(rateRaw)
  const capacity = num(capacityRaw)

  const concepts = monthly ? conceptsForBudget(monthly, heuristics) : null
  const daily = monthly ? monthly / 30.4 : null
  const enquiries = monthly && cpl ? monthly / cpl : null
  const bookings = enquiries !== null && rate !== null ? enquiries * Math.min(rate, 100) / 100 : null
  const smallest = [...heuristics].sort((a, b) => a.monthly - b.monthly)[0]

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-[var(--color-muted)]">Monthly ad budget ({currency})</span>
          <input className={INPUT} inputMode="decimal" value={monthlyRaw} onChange={(e) => setMonthly(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-[var(--color-muted)]">Expected cost per enquiry ({currency})</span>
          <input className={INPUT} inputMode="decimal" value={cplRaw} onChange={(e) => setCpl(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-[var(--color-muted)]">Expected enquiry-to-booking rate (%)</span>
          <input className={INPUT} inputMode="decimal" value={rateRaw} onChange={(e) => setRate(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-[var(--color-muted)]">Clinic capacity (consultations a month)</span>
          <input className={INPUT} inputMode="numeric" value={capacityRaw} onChange={(e) => setCapacity(e.target.value)} />
        </label>
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-live="polite">
        <div className="rounded border border-[var(--color-line)] px-3 py-2.5">
          <dt className="text-xs text-[var(--color-muted)]">Concurrent concepts</dt>
          <dd className="mt-0.5 text-lg font-medium tabular-nums">{concepts ? `${concepts.min}–${concepts.max}` : '—'}</dd>
          <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-muted)]">from the agency&apos;s budget table in Settings</p>
        </div>
        <div className="rounded border border-[var(--color-line)] px-3 py-2.5">
          <dt className="text-xs text-[var(--color-muted)]">Daily budget</dt>
          <dd className="mt-0.5 text-lg font-medium tabular-nums">{fmtMoney(daily, currency)}</dd>
          <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-muted)]">monthly budget over 30.4 days</p>
        </div>
        <div className="rounded border border-[var(--color-line)] px-3 py-2.5">
          <dt className="text-xs text-[var(--color-muted)]">Enquiries a month, if the assumption holds</dt>
          <dd className="mt-0.5 text-lg font-medium tabular-nums">{fmtCount(enquiries)}</dd>
          <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-muted)]">budget over the expected cost per enquiry</p>
        </div>
        <div className="rounded border border-[var(--color-line)] px-3 py-2.5">
          <dt className="text-xs text-[var(--color-muted)]">Bookings a month, if both assumptions hold</dt>
          <dd className="mt-0.5 text-lg font-medium tabular-nums">{fmtCount(bookings)}</dd>
          <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-muted)]">expected enquiries times the booking rate</p>
        </div>
      </dl>

      <ul className="flex flex-col gap-1 text-xs leading-5 text-[var(--color-muted)]">
        {monthly !== null && smallest && monthly > 0 && monthly < smallest.monthly ? (
          <li>This is below the smallest budget in the agency&apos;s table ({fmtMoney(smallest.monthly, currency)}). The range shown is the table&apos;s lowest row; with less money, fewer concepts get a fair showing.</li>
        ) : null}
        {concepts && enquiries !== null ? (
          <li>At {concepts.max} concepts that is about {fmtCount(enquiries / concepts.max)} expected enquiries per concept a month; at {concepts.min}, about {fmtCount(enquiries / concepts.min)}. Fewer concepts means each one can be judged sooner.</li>
        ) : null}
        {bookings !== null && capacity !== null && capacity > 0 && bookings > capacity ? (
          <li className="text-amber-900">The assumptions produce more bookings ({fmtCount(bookings)}) than the clinic says it can take ({fmtCount(capacity)}). Confirm capacity with the clinic or plan a lower budget; enquiries nobody can see are wasted money and a poor patient experience.</li>
        ) : null}
        {bookings !== null && capacity !== null && capacity > 0 && bookings <= capacity ? (
          <li>Capacity is not the constraint at this budget. That is an observation, not a recommendation to spend more: a budget is changed with the client, on evidence.</li>
        ) : null}
        <li>Internal planning heuristic, not a Meta requirement. The enquiry and booking figures are forecasts from the numbers typed above, not results.</li>
      </ul>
    </div>
  )
}
