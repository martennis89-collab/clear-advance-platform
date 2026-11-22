'use client'

import { useActionState, useMemo, useRef, useState } from 'react'
import { saveTemplate, type FollowupFormState } from '@/app/o/[org]/follow-ups/actions'
import { TAGS, TAG_GROUPS, renderTemplate, templateErrors, type TagDef } from '@/lib/followups/templates'

const INPUT = 'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1.5 text-sm text-[var(--color-ink)]'
const BUTTON = 'rounded border border-[var(--color-line)] px-2 py-1 text-xs disabled:opacity-50'
const LABEL = 'flex flex-col gap-1 text-xs text-[var(--color-muted)]'

/**
 * Wording on the left, the message as a patient would see it on the right.
 *
 * The preview is rendered in the browser by the same function the worker uses
 * (lib/followups/templates.ts), with example values - never a real patient's.
 * Tags are picked from the list, not typed from memory, and what cannot be
 * published is said here before anyone presses the button. The server checks
 * all of it again; this is only the faster way to find out.
 */
export function TemplateEditor({
  org,
  locale,
  templateId,
  purpose,
  initial,
  sample,
  dressing,
  canEdit,
  canPublish,
  hasMaster,
}: {
  org: string
  locale: 'bg' | 'en'
  templateId: string
  purpose: string
  initial: { subject: string; preview: string; body: string }
  /** Example values, with this clinic's own name and sender in place. */
  sample: Record<string, string>
  dressing: { brandColor?: string; footer?: string }
  canEdit: boolean
  canPublish: boolean
  hasMaster: boolean
}) {
  const [state, action, pending] = useActionState<FollowupFormState | null, FormData>(saveTemplate, null)
  const [subject, setSubject] = useState(initial.subject)
  const [preview, setPreview] = useState(initial.preview)
  const [body, setBody] = useState(initial.body)
  const [narrow, setNarrow] = useState(false)
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const t = (bg: string, en: string) => (locale === 'en' ? en : bg)

  const text = useMemo(() => ({ subject, preview, body }), [subject, preview, body])
  const errors = useMemo(() => templateErrors(text, purpose), [text, purpose])
  const rendered = useMemo(() => renderTemplate(text, sample, dressing), [text, sample, dressing])

  function insert(tag: TagDef) {
    const token = `{{${tag.key}}}`
    const area = bodyRef.current
    if (!area) return setBody((current) => current + token)
    const start = area.selectionStart ?? body.length
    const end = area.selectionEnd ?? body.length
    setBody(body.slice(0, start) + token + body.slice(end))
    requestAnimationFrame(() => {
      area.focus()
      area.setSelectionRange(start + token.length, start + token.length)
    })
  }

  const groups = Object.keys(TAG_GROUPS) as TagDef['group'][]

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form action={action} className="flex flex-col gap-4" aria-busy={pending}>
        <input type="hidden" name="org" value={org} />
        <input type="hidden" name="template_id" value={templateId} />
        <fieldset disabled={!canEdit || pending} className="flex flex-col gap-4">
          <label className={LABEL}>
            {t('Тема', 'Subject')}
            <input name="subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t('Кратък текст (вижда се до темата в пощата)', 'Preview text (shown beside the subject in an inbox)')}
            <input name="preview" value={preview} onChange={(e) => setPreview(e.target.value)} maxLength={200} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t('Съобщение', 'Message')}
            <textarea ref={bodyRef} name="body" value={body} onChange={(e) => setBody(e.target.value)} rows={16} maxLength={6000} className={`${INPUT} font-sans leading-relaxed`} />
          </label>
          <p className="text-xs text-[var(--color-muted)]">
            {t(
              'Обикновен текст. Празен ред започва нов абзац, **текст** е получер, а ред, започващ с „> “, е дребна бележка.',
              'Plain text. A blank line starts a paragraph, **text** is bold, and a line starting with “> ” is a quiet note.',
            )}
          </p>

          <div>
            <p className="text-xs text-[var(--color-muted)]">{t('Вмъкни поле', 'Insert tag')}</p>
            {groups.map((group) => (
              <div key={group} className="mt-2 flex flex-wrap items-center gap-2">
                <span className="w-16 text-xs text-[var(--color-muted)]">{TAG_GROUPS[group][locale]}</span>
                {TAGS.filter((tag) => tag.group === group).map((tag) => (
                  <button key={tag.key} type="button" onClick={() => insert(tag)} title={tag.note?.[locale] ?? `{{${tag.key}}}`} className={BUTTON}>
                    {tag.label[locale]}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </fieldset>

        {errors.length ? (
          <ul role="alert" className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            {errors.map((error) => (
              <li key={error.en}>{error[locale]}</li>
            ))}
          </ul>
        ) : null}

        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <button type="submit" name="intent" value="save" className={BUTTON}>{t('Запази чернова', 'Save draft')}</button>
            <button type="submit" name="intent" value="test" disabled={errors.length > 0} className={BUTTON}>{t('Изпрати тест до мен', 'Send a test to me')}</button>
            {canPublish ? (
              <button type="submit" name="intent" value="publish" disabled={errors.length > 0} className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
                {t('Публикувай', 'Publish')}
              </button>
            ) : null}
            {hasMaster ? (
              <button type="submit" name="intent" value="restore_master" className={BUTTON}>{t('Върни образеца', 'Restore master')}</button>
            ) : null}
          </div>
        ) : null}
        {!canPublish && canEdit ? (
          <p className="text-xs text-[var(--color-muted)]">{t('Публикуването е на собственика на клиниката.', 'Publishing is for an owner of the clinic.')}</p>
        ) : null}
        {state?.error ? <p role="alert" className="text-xs text-red-700">{state.error}</p> : null}
        {state?.ok ? <p role="status" className="text-xs text-emerald-800">{state.ok}</p> : null}
      </form>

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-[var(--color-muted)]">{t('Преглед с примерни данни', 'Preview with example values')}</p>
          <button type="button" onClick={() => setNarrow((value) => !value)} className={BUTTON} aria-pressed={narrow}>
            {narrow ? t('Широк екран', 'Desktop width') : t('Телефон', 'Phone width')}
          </button>
        </div>
        <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-3 text-sm">
          <p className="font-medium">{rendered.subject || '—'}</p>
          <p className="text-xs text-[var(--color-muted)]">{rendered.preview}</p>
        </div>
        {/* A sandboxed frame with no scripts: the preview is markup we built, shown the way a mail client would. */}
        <iframe
          title={t('Преглед на съобщението', 'Message preview')}
          sandbox=""
          srcDoc={`<!doctype html><meta charset="utf-8"><body style="margin:0">${rendered.html}</body>`}
          className="h-[34rem] rounded border border-[var(--color-line)] bg-white"
          style={{ width: narrow ? '22rem' : '100%' }}
        />
        {rendered.missing.length ? (
          <p className="text-xs text-amber-900">
            {t('Без стойност в примера:', 'No value in the example:')} {rendered.missing.join(', ')}
          </p>
        ) : null}
      </div>
    </div>
  )
}
