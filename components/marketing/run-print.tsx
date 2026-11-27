'use client'

/** The browser's own print dialog is how a report becomes a PDF; this button only opens it. */
export function PrintButton({ label = 'Print / save as PDF' }: { label?: string }) {
  return (
    <button type="button" onClick={() => window.print()} className="inline-flex items-center justify-center rounded border border-[var(--color-accent)] bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90">
      {label}
    </button>
  )
}
