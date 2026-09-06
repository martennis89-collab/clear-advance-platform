'use client'

import { useActionState, useState } from 'react'
import { eraseLead } from '@/app/admin/clients/actions'

/**
 * Erasing one person, for a right-to-be-forgotten request.
 *
 * Folded away behind a link rather than sitting open on the page: this is not a
 * routine action, and a permanently destructive button next to the ordinary
 * pipeline controls is an accident waiting to happen.
 */
export function LeadEraser({
  orgSlug,
  leadId,
  leadName,
  english,
}: {
  orgSlug: string
  leadId: string
  leadName: string
  english: boolean
}) {
  const [open, setOpen] = useState(false)
  const [state, action, pending] = useActionState(eraseLead, null)
  const t = (bg: string, en: string) => (english ? en : bg)

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-xs text-[var(--color-muted)] underline underline-offset-4"
      >
        {t('Изтрий безвъзвратно', 'Erase permanently')}
      </button>
    )
  }

  return (
    <div className="rounded border border-red-300 bg-red-50 p-4">
      <h3 className="text-sm font-medium text-red-900">
        {t('Изтриване на', 'Erase')} {leadName}
      </h3>
      <p className="mt-1 text-xs text-red-900">
        {t(
          'Изтрива запитването и всичко произлязло от него: часове, продажби, история и събития за реклама. Не може да бъде върнато.',
          'Deletes the lead and everything derived from it: appointments, sales, history and conversion events. This cannot be undone.',
        )}
      </p>
      <p className="mt-2 text-xs text-red-900">
        {t(
          'Конверсии, които Meta вече е приела, не се оттеглят от това действие — за тях се иска отделно от Meta.',
          'Conversions Meta has already accepted are not retracted by this — that is a separate request to Meta.',
        )}
      </p>

      <form action={action} className="mt-3 flex items-end gap-2">
        <input type="hidden" name="org" value={orgSlug} />
        <input type="hidden" name="lead_id" value={leadId} />
        <label className="flex flex-1 flex-col gap-1 text-xs text-red-900">
          {t('Напишете ERASE, за да потвърдите', 'Type ERASE to confirm')}
          <input
            name="confirm"
            autoComplete="off"
            className="rounded border border-red-300 bg-white px-3 py-2 text-sm text-ink"
          />
        </label>
        <button
          type="submit"
          disabled={pending}
          className="rounded bg-red-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {pending ? t('Изтриване…', 'Erasing…') : t('Изтрий', 'Erase')}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="px-2 py-2 text-sm text-red-900 underline underline-offset-4"
        >
          {t('Отказ', 'Cancel')}
        </button>
      </form>

      {state?.error ? <p className="mt-2 text-sm text-red-800">{state.error}</p> : null}
    </div>
  )
}
