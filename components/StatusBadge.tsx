import { STATUS_BG, STATUS_EN, STATUS_TONE } from '@/lib/pipeline'
import type { LeadStatus } from '@/lib/types'

export function StatusBadge({
  status,
  locale = 'bg',
}: {
  status: LeadStatus
  locale?: 'bg' | 'en'
}) {
  const label = locale === 'bg' ? STATUS_BG[status] : STATUS_EN[status]
  return (
    <span
      className={`inline-block whitespace-nowrap rounded border px-2 py-0.5 text-xs ${STATUS_TONE[status]}`}
    >
      {label}
    </span>
  )
}
