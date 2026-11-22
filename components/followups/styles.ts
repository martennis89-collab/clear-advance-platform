/**
 * The handful of class strings the follow-up screens share, taken from the
 * existing lead page so the two read as one application. Not a design system:
 * a plain module, so Server Components can import it (a constant exported from
 * a "use client" file would arrive as a reference, not a string).
 */
export const BUTTON = 'rounded border border-[var(--color-line)] px-2 py-1 text-xs disabled:opacity-50'
export const PRIMARY = 'rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50'
export const INPUT = 'rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1.5 text-sm text-[var(--color-ink)] max-w-full'
export const PANEL = 'min-w-0 rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5'
export const LABEL = 'flex max-w-full min-w-0 flex-col gap-1 text-xs text-[var(--color-muted)]'
export const MUTED = 'text-sm text-[var(--color-muted)]'
