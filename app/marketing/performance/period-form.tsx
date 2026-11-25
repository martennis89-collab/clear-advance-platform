import type { ReactNode } from 'react'
import { BUTTON, Field, INPUT } from '@/components/marketing/ui'
import { PERIOD_PRESETS, type Period } from '@/lib/marketing/funnel'

/**
 * The window a page of figures is about, as a GET form so the window is in the
 * URL. Custom dates are always visible: hiding them behind the preset would
 * need a script, and two extra inputs cost less than that.
 */
export function PeriodForm({ period, children, hidden }: { period: Period; children?: ReactNode; hidden?: Record<string, string | undefined> }) {
  return (
    <form method="get" className="flex flex-wrap items-end gap-3">
      {Object.entries(hidden ?? {}).map(([name, value]) => (value ? <input key={name} type="hidden" name={name} value={value} /> : null))}
      {children}
      <Field label="Period">
        <select name="range" defaultValue={period.key} className={INPUT}>
          {PERIOD_PRESETS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </Field>
      <Field label="From (custom)"><input type="date" name="from" defaultValue={period.key === 'custom' ? period.from : ''} className={INPUT} /></Field>
      <Field label="To (custom)"><input type="date" name="to" defaultValue={period.key === 'custom' ? period.to : ''} className={INPUT} /></Field>
      <button type="submit" className={BUTTON}>Show</button>
    </form>
  )
}
