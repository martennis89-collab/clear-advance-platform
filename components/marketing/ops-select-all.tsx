'use client'

/**
 * "Select all" for the task list's bulk form. The only script on the page, and
 * only a convenience: every checkbox it ticks can be ticked by hand, and the
 * form posts the same without it.
 */
export function OpsSelectAll({ name, label = 'Select all tasks on this page' }: { name: string; label?: string }) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      onChange={(event) => {
        const form = event.currentTarget.form
        if (!form) return
        for (const box of form.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][name="${name}"]`)) box.checked = event.currentTarget.checked
      }}
    />
  )
}
