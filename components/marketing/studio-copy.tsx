'use client'

import { useState } from 'react'

/** Copies the production prompt. The clipboard is the one thing here a server component cannot reach. */
export function CopyButton({ text, label = 'Copy prompt' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setState('copied')
    } catch {
      // No clipboard permission (or an insecure origin): say so, and the text is still selectable below.
      setState('failed')
    }
    window.setTimeout(() => setState('idle'), 2500)
  }
  return (
    <button type="button" onClick={copy} className="inline-flex items-center justify-center rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1 text-xs hover:border-[var(--color-ink)]">
      <span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy — select the text instead' : label}</span>
    </button>
  )
}
