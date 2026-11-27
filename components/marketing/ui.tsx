import Link from 'next/link'
import type { ReactNode } from 'react'
import {
  APPLICABILITY_LABELS, EVIDENCE_LABELS, OPERATIONAL_LABELS,
  type Applicability, type DataSource, type EvidenceStatus, type OperationalStatus,
} from '@/lib/marketing/types'

/**
 * The few pieces every Marketing OS screen shares. Server components in the
 * application's existing look: bordered panels, small muted labels, one accent
 * colour. Colour is never the only signal: every tag says its state in words,
 * and the three kinds of status each have their own prefix letter so they
 * cannot be mistaken for each other when they sit side by side.
 */

export const TONES = {
  good: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  info: 'border-sky-300 bg-sky-50 text-sky-900',
  wait: 'border-amber-300 bg-amber-50 text-amber-900',
  stop: 'border-red-300 bg-red-50 text-red-900',
  quiet: 'border-[var(--color-line)] bg-[var(--color-panel)] text-[var(--color-muted)]',
} as const
export type Tone = keyof typeof TONES

export function Tag({ tone = 'quiet', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span title={title} className={`inline-block max-w-full whitespace-normal break-words sm:whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] leading-4 ${TONES[tone]}`}>{children}</span>
}

const OPERATIONAL_TONE: Record<OperationalStatus, Tone> = {
  not_planned: 'quiet', planned: 'quiet', brief_created: 'info', in_production: 'info', awaiting_review: 'wait', approved: 'info',
  ready_to_publish: 'info', published: 'wait', active_delivery: 'good', paused: 'quiet', archived: 'quiet',
}
const EVIDENCE_TONE: Record<EvidenceStatus, Tone> = {
  untested: 'quiet', insufficient_data: 'quiet', inconclusive: 'wait', promising: 'info', validated: 'good', unsuccessful: 'stop', needs_retesting: 'wait',
}
const APPLICABILITY_TONE: Record<Applicability, Tone> = { applicable: 'quiet', requires_review: 'wait', not_applicable: 'quiet' }

export function OperationalTag({ status, manual }: { status: OperationalStatus; manual?: boolean }) {
  return <Tag tone={OPERATIONAL_TONE[status]} title={`Operational status${manual ? ' (set by hand)' : ''}`}>{OPERATIONAL_LABELS[status]}{manual ? ' *' : ''}</Tag>
}
export function EvidenceTag({ status, manual }: { status: EvidenceStatus; manual?: boolean }) {
  return <Tag tone={EVIDENCE_TONE[status]} title={`Evidence status${manual ? ' (set by hand)' : ''}`}>{EVIDENCE_LABELS[status]}{manual ? ' *' : ''}</Tag>
}
export function ApplicabilityTag({ status, reason }: { status: Applicability; reason?: string | null }) {
  return <Tag tone={APPLICABILITY_TONE[status]} title={reason ?? 'Applicability'}>{APPLICABILITY_LABELS[status]}</Tag>
}

const STATUS_TONE: Record<string, Tone> = {
  draft: 'quiet', todo: 'quiet', planned: 'quiet', planning: 'quiet', onboarding: 'wait', unreviewed: 'wait', observation: 'quiet', needs_review: 'wait',
  in_review: 'wait', awaiting_approval: 'wait', not_reviewed: 'wait', applying: 'info', doing: 'info', running: 'info', proposed: 'wait', revision_requested: 'wait', deferred: 'quiet', open: 'info',
  approved: 'good', ready: 'good', published: 'good', live: 'good', active: 'good', done: 'good', completed: 'good', reviewed: 'good', used: 'good', converted: 'good', ok: 'good',
  paused: 'quiet', ended: 'quiet', archived: 'quiet', cancelled: 'quiet', retired: 'quiet', dismissed: 'quiet', resolved: 'quiet', rolled_back: 'quiet',
  rejected: 'stop', failed: 'stop',
}
/** A plain workflow status: "in_review" -> "In review". */
export function StatusTag({ status }: { status: string }) {
  const label = status.replaceAll('_', ' ')
  return <Tag tone={STATUS_TONE[status] ?? 'quiet'}>{label.charAt(0).toUpperCase() + label.slice(1)}</Tag>
}

const SOURCE: Record<DataSource | 'fixture' | 'missing', [string, Tone]> = {
  manual: ['Entered by hand', 'quiet'], import: ['Imported file', 'info'], sync: ['Synced from Meta', 'good'], fixture: ['Test fixture, not live', 'stop'], missing: ['No data', 'wait'],
}
/** Where a figure came from. Shown wherever a figure is. */
export function SourceTag({ source }: { source: DataSource | 'fixture' | 'missing' }) {
  return <Tag tone={SOURCE[source][1]}>{SOURCE[source][0]}</Tag>
}

/** Starter content was drafted to be reviewed. It is not validated intelligence, and says so. */
export function ReviewTag({ state }: { state: 'needs_review' | 'reviewed' }) {
  return state === 'reviewed' ? <Tag tone="good">Reviewed</Tag> : <Tag tone="wait" title="Starter content. Not validated marketing intelligence until someone reviews it.">Starter — needs review</Tag>
}

export function PageHeader({ title, lead, actions, crumbs }: { title: string; lead?: ReactNode; actions?: ReactNode; crumbs?: [string, string][] }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        {crumbs?.length ? (
          <nav aria-label="Breadcrumb" className="mb-1 flex flex-wrap gap-1 text-xs text-[var(--color-muted)]">
            {crumbs.map(([label, href], i) => (
              <span key={href}>
                {i ? <span aria-hidden className="mr-1">/</span> : null}
                <Link href={href} className="underline underline-offset-4">{label}</Link>
              </span>
            ))}
          </nav>
        ) : null}
        <h1 className="break-words text-lg font-medium tracking-tight">{title}</h1>
        {lead ? <p className="mt-1 max-w-3xl text-sm text-[var(--color-muted)]">{lead}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export function Panel({ title, note, actions, children, id }: { title?: string; note?: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="min-w-0 rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
      {title ? (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)] px-4 py-2.5">
          <div className="min-w-0">
            <h2 className="text-sm font-medium">{title}</h2>
            {note ? <p className="text-xs text-[var(--color-muted)]">{note}</p> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      <div className="min-w-0 p-4">{children}</div>
    </section>
  )
}

export function Figure({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2.5">
      <dt className="text-xs text-[var(--color-muted)]">{label}</dt>
      <dd className="mt-0.5 text-lg font-medium tabular-nums">{value}</dd>
      {note ? <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-muted)]">{note}</p> : null}
    </div>
  )
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-[var(--color-muted)]">{label}</dt>
      <dd className="whitespace-pre-wrap break-words text-sm">{children || <span className="text-[var(--color-muted)]">—</span>}</dd>
    </div>
  )
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded border border-dashed border-[var(--color-line)] px-4 py-6 text-center text-sm text-[var(--color-muted)]">
      <p>{children}</p>
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  )
}

/** What a server action said. `?error=` is a refusal; `?ok=` is a quiet confirmation. */
export function Notice({ error, ok }: { error?: string; ok?: string }) {
  if (error) return <p role="alert" className="rounded border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900">{error}</p>
  if (ok) return <p role="status" className="rounded border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">{ok}</p>
  return null
}

export function Caveat({ children }: { children: ReactNode }) {
  return <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">{children}</p>
}

/** Link-based tabs: the active one is in the URL, so a tab can be bookmarked and the back button works. */
export function Tabs({ tabs, active, base }: { tabs: [string, string][]; active: string; base: string }) {
  return (
    <nav aria-label="Sections" className="-mb-px flex gap-1 overflow-x-auto border-b border-[var(--color-line)]">
      {tabs.map(([key, label]) => (
        <Link
          key={key}
          href={`${base}${base.includes('?') ? '&' : '?'}tab=${key}`}
          aria-current={key === active ? 'page' : undefined}
          className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${key === active ? 'border-[var(--color-accent)] font-medium text-[var(--color-ink)]' : 'border-transparent text-[var(--color-muted)] hover:text-[var(--color-ink)]'}`}
        >
          {label}
        </Link>
      ))}
    </nav>
  )
}

export function Field({ label, hint, children, wide }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`flex flex-col gap-1 text-sm ${wide ? 'sm:col-span-2' : ''}`}>
      <span className="text-xs font-medium text-[var(--color-muted)]">{label}</span>
      {children}
      {hint ? <span className="text-[11px] leading-4 text-[var(--color-muted)]">{hint}</span> : null}
    </label>
  )
}

export const INPUT = 'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]'
export const TEXTAREA = `${INPUT} min-h-20 leading-5`
export const BUTTON = 'inline-flex items-center justify-center rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-1.5 text-sm hover:border-[var(--color-ink)]'
export const BUTTON_PRIMARY = 'inline-flex items-center justify-center rounded border border-[var(--color-accent)] bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90'
export const BUTTON_SMALL = 'inline-flex items-center justify-center rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1 text-xs hover:border-[var(--color-ink)]'
export const BUTTON_DANGER = 'inline-flex items-center justify-center rounded border border-red-300 bg-[var(--color-panel)] px-2 py-1 text-xs text-red-800 hover:border-red-600'
export const TABLE_WRAP = 'relative min-w-0 max-w-full overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]'
export const TABLE = 'w-full border-collapse text-sm'
export const TH = 'whitespace-nowrap border-b border-[var(--color-line)] px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]'
export const TD = 'border-b border-[var(--color-line)] px-3 py-2 align-top'
export const LINK = 'underline underline-offset-4'
export const GRID2 = 'grid grid-cols-1 gap-3 sm:grid-cols-2'
export const GRID4 = 'grid grid-cols-2 gap-3 lg:grid-cols-4'
export const CODE = 'rounded bg-[var(--color-page)] px-1 py-0.5 font-mono text-[11px]'

export const fmtDate = (iso: string | null | undefined): string =>
  iso ? new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Sofia' }) : '—'

export const fmtWhen = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Sofia' }) : '—'
