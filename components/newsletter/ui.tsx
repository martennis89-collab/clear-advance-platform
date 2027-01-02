import type { ReactNode } from 'react'
import { ISSUE_STATUS_LABELS, STATUS_LABELS, checkLabel, checkState, type IssueRow, type IssueStatus, type Locale, type SubscriberStatus } from '@/lib/newsletter/domain'

/**
 * The few pieces the education screens share. Plain server components in the
 * application's existing look: a bordered panel, small muted labels, one
 * accent colour. Colour is never the only signal - every tag says its state in
 * words.
 */

const TONES = {
  good: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  wait: 'border-amber-300 bg-amber-50 text-amber-900',
  stop: 'border-red-300 bg-red-50 text-red-900',
  quiet: 'border-[var(--color-line)] bg-[var(--color-panel)] text-[var(--color-muted)]',
} as const

export function Tag({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return <span className={`inline-block whitespace-nowrap rounded border px-2 py-0.5 text-xs ${TONES[tone]}`}>{children}</span>
}

const ISSUE_TONE: Record<IssueStatus, keyof typeof TONES> = {
  draft: 'quiet',
  needs_approval: 'wait',
  approved: 'wait',
  scheduled: 'good',
  sending: 'good',
  sent: 'good',
  paused: 'wait',
  cancelled: 'quiet',
  failed: 'stop',
  disapproved: 'stop',
}
export function IssueTag({ status, locale }: { status: IssueStatus; locale: Locale }) {
  return <Tag tone={ISSUE_TONE[status]}>{ISSUE_STATUS_LABELS[status][locale]}</Tag>
}

/**
 * Whether a person approved this version, said no, or nobody has looked - in
 * words, beside the status, wherever an issue is listed. "Scheduled" alone
 * does not say which, and the difference is the whole point.
 */
export function CheckTag({ issue, locale }: { issue: Pick<IssueRow, 'status' | 'approved_version' | 'version' | 'approval_kind'>; locale: Locale }) {
  if (issue.status === 'cancelled' || issue.status === 'disapproved') return null
  const state = checkState(issue)
  const auto = issue.approval_kind === 'auto'
  return <Tag tone={state === 'approved' && !auto ? 'good' : 'wait'}>{checkLabel(issue)[locale]}</Tag>
}

const SUBSCRIBER_TONE: Record<SubscriberStatus, keyof typeof TONES> = {
  subscribed: 'good',
  review_required: 'wait',
  unsubscribed: 'quiet',
  bounced: 'stop',
  complained: 'stop',
  suppressed: 'quiet',
}
export function SubscriberTag({ status, locale }: { status: SubscriberStatus; locale: Locale }) {
  return <Tag tone={SUBSCRIBER_TONE[status]}>{STATUS_LABELS[status][locale]}</Tag>
}

/** One labelled fact: what, when, from whom, to whom. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-[var(--color-muted)]">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  )
}

/** One number with what it counts and, where it is a share, what it is a share of. */
export function Figure({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3">
      <dt className="text-xs text-[var(--color-muted)]">{label}</dt>
      <dd className="mt-1 text-xl font-medium tabular-nums">{value}</dd>
      {note ? <p className="mt-1 text-xs text-[var(--color-muted)]">{note}</p> : null}
    </div>
  )
}

/** What each delivery state means, in the words shown. "Accepted" is deliberately not "delivered". */
export const DELIVERY_STATES: Record<'queued' | 'accepted' | 'delivered' | 'bounced' | 'complained' | 'failed', { bg: string; en: string; tone: keyof typeof TONES }> = {
  queued: { bg: 'Чака изпращане', en: 'Waiting to be sent', tone: 'quiet' },
  accepted: { bg: 'Прието от доставчика', en: 'Accepted by the provider', tone: 'wait' },
  delivered: { bg: 'Доставено', en: 'Delivered', tone: 'good' },
  bounced: { bg: 'Върнато', en: 'Bounced', tone: 'stop' },
  complained: { bg: 'Оплакване за спам', en: 'Spam complaint', tone: 'stop' },
  failed: { bg: 'Неуспешно', en: 'Failed', tone: 'stop' },
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded border border-dashed border-[var(--color-line)] px-4 py-6 text-center text-sm text-[var(--color-muted)]">{children}</p>
}

export const TABLE = 'w-full border-collapse text-sm'
export const TH = 'border-b border-[var(--color-line)] px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]'
export const TD = 'border-b border-[var(--color-line)] px-3 py-2 align-top'
export const LINK = 'underline underline-offset-4'
