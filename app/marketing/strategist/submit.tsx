'use client'

import { useFormStatus } from 'react-dom'

/**
 * A submit button that says it is working. A question to a model can take a
 * minute; without this the page looks dead and people press again. Disabled
 * only while its own form is in flight, so the rest of the page stays usable.
 */
export function SubmitButton({ children, busy, className }: { children: React.ReactNode; busy: string; className: string }) {
  const { pending } = useFormStatus()
  return (
    // The visually hidden status is absolutely positioned; its own relative wrapper keeps it from widening the page.
    <span className="relative inline-flex">
      <button type="submit" className={`${className} disabled:cursor-wait disabled:opacity-60`} disabled={pending} aria-disabled={pending}>
        {pending ? busy : children}
      </button>
      <span role="status" aria-live="polite" className="sr-only">{pending ? busy : ''}</span>
    </span>
  )
}
