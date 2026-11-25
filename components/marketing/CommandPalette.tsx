'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState } from 'react'

interface Hit { kind: string; title: string; subtitle: string | null; href: string }

const CREATE: [string, string][] = [
  ['/marketing/clients/new', 'New client'],
  ['/marketing/studio', 'New creative brief'],
  ['/marketing/campaigns?new=1', 'New campaign'],
  ['/marketing/testing?new=1', 'New experiment'],
  ['/marketing/tasks?new=1', 'New task'],
  ['/marketing/research?new=1', 'Save a competitor ad'],
]

/**
 * Global search and the command palette in one box: Ctrl or Cmd + K from
 * anywhere. Typing searches every record the person may read (the query runs
 * under their own session); with nothing typed it lists places and quick
 * creates. Arrow keys move, Enter goes, Escape closes.
 */
export function CommandPalette({ nav, clients }: { nav: [string, string][]; clients: { code: string; name: string }[] }) {
  const router = useRouter()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[]>([])
  const [busy, setBusy] = useState(false)
  const [index, setIndex] = useState(0)

  const open = () => {
    dialog.current?.showModal()
    setQ('')
    setHits([])
    setIndex(0)
    input.current?.focus()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        open()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setBusy(true)
      try {
        const res = await fetch(`/marketing/search/results?q=${encodeURIComponent(term)}`, { signal: controller.signal })
        if (res.ok) setHits(((await res.json()) as { hits: Hit[] }).hits)
      } catch {
        // Aborted by the next keystroke, or offline: the list simply stays as it was.
      } finally {
        setBusy(false)
      }
    }, 180)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [q])

  const items: Hit[] = useMemo(() => {
    const term = q.trim().toLowerCase()
    const places = [
      ...CREATE.map(([href, title]) => ({ kind: 'create', title, subtitle: null, href })),
      ...nav.map(([href, title]) => ({ kind: 'go to', title, subtitle: null, href })),
      ...clients.map((c) => ({ kind: 'client', title: c.name, subtitle: c.code, href: `/marketing/clients/${c.code}` })),
    ]
    if (term.length < 2) return places.slice(0, 14)
    return [...places.filter((p) => p.title.toLowerCase().includes(term)).slice(0, 5), ...hits.filter((h) => h.kind !== 'client')]
  }, [q, hits, nav, clients])

  const go = (href: string) => {
    dialog.current?.close()
    router.push(href)
  }

  return (
    <>
      <button type="button" onClick={open} className="flex w-full items-center justify-between rounded border border-[var(--color-line)] bg-[var(--color-page)] px-2.5 py-1.5 text-left text-xs text-[var(--color-muted)] hover:border-[var(--color-ink)]">
        <span>Search or jump to…</span>
        <kbd className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-1 font-sans text-[10px]">Ctrl K</kbd>
      </button>
      <dialog ref={dialog} aria-label="Search and commands" className="m-auto mt-[12vh] w-[min(40rem,calc(100vw-2rem))] rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-0 text-[var(--color-ink)] shadow-xl backdrop:bg-black/30" onClick={(e) => { if (e.target === dialog.current) dialog.current?.close() }}>
        <div className="border-b border-[var(--color-line)] p-2">
          <input
            ref={input}
            value={q}
            onChange={(e) => { setQ(e.target.value); setIndex(0) }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(i + 1, items.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)) }
              else if (e.key === 'Enter' && items[index]) { e.preventDefault(); go(items[index].href) }
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-results"
            aria-label="Search clients, angles, concepts, hooks, creatives, campaigns, experiments, research, tasks"
            placeholder="Search clients, angles, concepts, hooks, creatives, campaigns…"
            className="w-full bg-transparent px-2 py-1.5 text-sm outline-none"
          />
        </div>
        <ul id="palette-results" role="listbox" className="max-h-[50vh] overflow-y-auto py-1">
          {items.map((item, i) => (
            <li key={`${item.kind}:${item.href}:${i}`} role="option" aria-selected={i === index}>
              <button type="button" onMouseEnter={() => setIndex(i)} onClick={() => go(item.href)} className={`flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-sm ${i === index ? 'bg-[var(--color-page)]' : ''}`}>
                <span className="w-20 shrink-0 text-[11px] uppercase tracking-wide text-[var(--color-muted)]">{item.kind}</span>
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                {item.subtitle ? <span className="shrink-0 text-xs text-[var(--color-muted)]">{item.subtitle}</span> : null}
              </button>
            </li>
          ))}
          {!items.length ? <li className="px-3 py-4 text-center text-sm text-[var(--color-muted)]">{busy ? 'Searching…' : 'Nothing found.'}</li> : null}
        </ul>
      </dialog>
    </>
  )
}
