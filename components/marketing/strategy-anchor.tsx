'use client'

import { useEffect } from 'react'

/**
 * Links to an angle, a concept or a hook are a playbook URL with the code as
 * its fragment. The fragment never reaches the server, the target sits inside
 * a closed <details>, and it lives on one tab only - so the browser alone
 * cannot land on it. This opens the target's ancestors and scrolls to it, or
 * moves to the tab that has it.
 */
export function StrategyAnchor({ fallback }: { fallback?: string }) {
  useEffect(() => {
    const go = () => {
      const id = decodeURIComponent(window.location.hash.slice(1))
      if (!id) return
      const target = document.getElementById(id)
      if (!target) {
        // Straight after an action the target may be gone on purpose (just archived); stay and show what the action said.
        const answered = /[?&](ok|error)=/.test(window.location.search)
        if (fallback && !answered) window.location.replace(`${fallback}#${encodeURIComponent(id)}`)
        return
      }
      for (let el: HTMLElement | null = target; el; el = el.parentElement) {
        if (el instanceof HTMLDetailsElement) el.open = true
      }
      target.scrollIntoView({ block: 'start' })
    }
    go()
    window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [fallback])
  return null
}
