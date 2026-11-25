import { setArchived, setReviewState } from '@/app/marketing/playbooks/actions'
import { REQUIRE_LABELS } from '@/lib/marketing/status'
import { AWARENESS, FORMATS } from '@/lib/marketing/types'
import { BUTTON_DANGER, BUTTON_SMALL } from './ui'

/**
 * The small controls every level of the library shares: an angle, a concept,
 * a hook and a playbook item are all reviewed and archived the same way, and
 * tagged with the same awareness levels and required facts.
 */

type Kind = 'angle' | 'concept' | 'hook' | 'item'

export function ReviewButton({ kind, id, state, back }: { kind: Kind; id: string; state: 'needs_review' | 'reviewed'; back: string }) {
  return (
    <form action={setReviewState}>
      <input type="hidden" name="kind" value={kind} /><input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} />
      <input type="hidden" name="state" value={state === 'reviewed' ? 'needs_review' : 'reviewed'} />
      <button type="submit" className={BUTTON_SMALL}>{state === 'reviewed' ? 'Reopen review' : 'Mark reviewed'}</button>
    </form>
  )
}

export function ArchiveButton({ kind, id, archived, back }: { kind: Kind; id: string; archived: boolean; back: string }) {
  return (
    <form action={setArchived}>
      <input type="hidden" name="kind" value={kind} /><input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} />
      <input type="hidden" name="archived" value={archived ? '0' : '1'} />
      <button type="submit" className={archived ? BUTTON_SMALL : BUTTON_DANGER}>{archived ? 'Restore' : 'Archive'}</button>
    </form>
  )
}

const CHECK = 'flex items-center gap-1.5 text-sm'
const SET = 'flex flex-col gap-1.5'
const LEGEND = 'text-xs font-medium text-[var(--color-muted)]'

export function Checks({ legend, name, options, selected, hint }: { legend: string; name: string; options: [string, string][]; selected: string[]; hint?: string }) {
  // A value the row already carries but the list no longer offers is kept, so saving a form never silently drops it.
  const all = [...options, ...selected.filter((s) => !options.some(([value]) => value === s)).map((s): [string, string] => [s, s])]
  return (
    <fieldset className={SET}>
      <legend className={LEGEND}>{legend}</legend>
      {all.length ? (
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1.5">
          {all.map(([value, label]) => (
            <label key={value} className={CHECK}><input type="checkbox" name={name} value={value} defaultChecked={selected.includes(value)} /> {label}</label>
          ))}
        </div>
      ) : <p className="mt-1 text-xs text-[var(--color-muted)]">None defined yet.</p>}
      {hint ? <p className="text-[11px] leading-4 text-[var(--color-muted)]">{hint}</p> : null}
    </fieldset>
  )
}

export function AwarenessChecks({ selected }: { selected: number[] }) {
  return <Checks legend="Awareness levels" name="awareness" options={Object.entries(AWARENESS).map(([level, label]) => [level, `${level} · ${label}`])} selected={selected.map(String)} />
}

export function RequireChecks({ selected }: { selected: string[] }) {
  return <Checks legend="Requires verified with the clinic" name="requires" options={Object.entries(REQUIRE_LABELS)} selected={selected} hint="A client who has not verified these sees this as needing review, not as applicable." />
}

export function FormatChecks({ selected }: { selected: string[] }) {
  return <Checks legend="Formats" name="formats" options={Object.entries(FORMATS).map(([key, f]) => [key, f.label])} selected={selected} />
}

export const awarenessText = (levels: number[]): string => levels.length ? [...levels].sort().map((l) => `${l} ${AWARENESS[l] ?? ''}`.trim()).join(', ') : ''
export const requiresText = (keys: string[]): string => keys.map((k) => REQUIRE_LABELS[k] ?? k).join(', ')
