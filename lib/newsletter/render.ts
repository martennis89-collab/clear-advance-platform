/**
 * Turning an issue into the e-mail one person receives.
 *
 * An issue is plain text with four conveniences: a blank line starts a
 * paragraph, a line starting "## " is a heading, lines starting "- " are a
 * list, and **text** is bold. There is no HTML in an issue and none can arrive
 * through a tag: every value is escaped, and a link is only ever built from a
 * tag whose value is an https address.
 *
 * The footer - who sent this, why you are receiving it, how to stop - is added
 * here and is not part of the text anyone edits, so no edit can remove the
 * unsubscribe link.
 *
 * Pure, so the preview a clinic approves and the message the worker sends come
 * from the same code.
 */
import type { IssueRow, L, Locale } from './domain'

export interface TagDef {
  key: string
  label: L
  /** Without a value: 'drop' leaves the line out, 'empty' writes nothing, 'block' stops the send. */
  missing: 'drop' | 'empty' | 'block'
  url?: boolean
  example: string
}

export const TAGS: readonly TagDef[] = [
  { key: 'patient.first_name', label: { bg: 'Име на получателя', en: "Recipient's first name" }, missing: 'empty', example: 'Мария' },
  { key: 'clinic.name', label: { bg: 'Име на клиниката', en: 'Clinic name' }, missing: 'block', example: 'Дентален център Пример' },
  { key: 'clinic.phone', label: { bg: 'Телефон на клиниката', en: 'Clinic telephone' }, missing: 'drop', example: '+359 2 000 0000' },
  { key: 'clinic.website_url', label: { bg: 'Сайт на клиниката', en: 'Clinic website' }, missing: 'drop', url: true, example: 'https://example.test' },
  { key: 'unsubscribe.url', label: { bg: 'Връзка за отписване', en: 'Unsubscribe link' }, missing: 'block', url: true, example: 'https://example.test/n/example' },
]
const tagDef = (key: string) => TAGS.find((t) => t.key === key) ?? null
export const SAMPLE_VALUES: Record<string, string> = Object.fromEntries(TAGS.map((t) => [t.key, t.example]))

const TAG = /\{\{\s*([^{}]*?)\s*\}\}/g
export const tagsIn = (text: string): string[] => [...text.matchAll(TAG)].map((m) => m[1])
export const HTTPS = /^https:\/\/[^\s<>"']{4,300}$/

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
/** Punctuation an empty name leaves behind: "Здравейте, ," becomes "Здравейте,". */
const tidy = (s: string) => s.replace(/[ \t]+,/g, ',').replace(/,(\s*,)+/g, ',').replace(/[ \t]{2,}/g, ' ')

export type IssueText = Pick<IssueRow, 'subject' | 'preview' | 'intro' | 'body' | 'sources' | 'disclaimer' | 'signoff'>

/** What must be fixed in the words a person typed before they can be saved. */
export function textErrors(text: string): L[] {
  const out: L[] = []
  for (const key of new Set(tagsIn(text))) {
    if (!tagDef(key)) out.push({ bg: `„{{${key}}}“ не е поле. Изберете от списъка.`, en: `“{{${key}}}” is not a tag. Choose one from the list.` })
  }
  if (/\{\{|\}\}/.test(text.replace(TAG, ''))) out.push({ bg: 'Едно поле не е затворено правилно.', en: 'A tag is not closed properly.' })
  if (/<\/?[a-z][^>]*>/i.test(text)) out.push({ bg: 'Не се допуска HTML. Пишете обикновен текст.', en: 'HTML is not allowed. Use plain text.' })
  if (/https?:\/\//i.test(text)) out.push({ bg: 'Не изписвайте уеб адреси. Използвайте поле за връзка.', en: 'Do not type web addresses. Use a link tag.' })
  return out
}

export interface Rendered {
  subject: string
  preview: string
  html: string
  text: string
  /** Tags the message needs and has no value for. Not empty means: do not send. */
  missing: string[]
}

export interface Dressing {
  clinicName: string
  address?: string
  color?: string
  footer?: string
  locale: Locale
  testBanner?: string
}

/**
 * Render one issue for one person. A link tag whose value is not an https
 * address counts as having no value.
 */
export function renderIssue(issue: IssueText, values: Record<string, string | null | undefined>, dress: Dressing): Rendered {
  const missing = new Set<string>()
  const value = (key: string): string | null => {
    const def = tagDef(key)
    if (!def) {
      missing.add(key)
      return null
    }
    let v = (values[key] ?? '').toString().trim()
    if (def.url && v && !HTTPS.test(v)) v = ''
    if (v) return v
    if (def.missing === 'block') missing.add(key)
    return null
  }
  /** A line that leans on an optional detail the clinic has not given is left out whole. */
  const dropped = (line: string) => tagsIn(line).some((key) => tagDef(key)?.missing === 'drop' && value(key) === null)
  const plain = (line: string) => tidy(line.replace(TAG, (_, key: string) => value(key) ?? ''))
  const color = /^#[0-9a-f]{6}$/i.test(dress.color ?? '') ? dress.color! : '#14524a'
  const inline = (line: string) =>
    tidy(
      esc(line)
        .replace(TAG, (_, key: string) => {
          const v = value(key)
          if (v === null) return ''
          return tagDef(key)?.url ? `<a href="${esc(v)}" style="color:${color}">${esc(v)}</a>` : esc(v)
        })
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>'),
    )

  const P = 'margin:0 0 14px;line-height:1.6'
  const html: string[] = []
  const text: string[] = []
  const block = (source: string) => {
    for (const para of source.replace(/\r/g, '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)) {
      const lines = para.split('\n').filter((line) => !dropped(line))
      if (!lines.length) continue
      if (lines.every((line) => line.startsWith('- '))) {
        html.push(`<ul style="margin:0 0 14px;padding-left:20px;line-height:1.6">${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join('')}</ul>`)
        text.push(lines.map((line) => `• ${plain(line.slice(2)).replace(/\*\*(.+?)\*\*/g, '$1')}`).join('\n'))
      } else if (lines.length === 1 && lines[0].startsWith('## ')) {
        html.push(`<h2 style="margin:22px 0 10px;font-size:17px;line-height:1.35">${inline(lines[0].slice(3))}</h2>`)
        text.push(plain(lines[0].slice(3)).toUpperCase())
      } else {
        html.push(`<p style="${P}">${lines.map(inline).join('<br>')}</p>`)
        text.push(lines.map((line) => plain(line).replace(/\*\*(.+?)\*\*/g, '$1')).join('\n'))
      }
    }
  }

  block(issue.intro)
  block(issue.body)
  block(issue.signoff)

  const en = dress.locale === 'en'
  const quiet = 'margin:0 0 10px;color:#6b6d68;font-size:13px;line-height:1.5'
  const cited = (issue.sources ?? []).filter((s) => !s.internal && s.label?.trim())
  if (cited.length) {
    html.push(`<p style="${quiet}">${esc(en ? 'Sources' : 'Източници')}: ${cited.map((s) => esc(s.label.trim())).join('; ')}</p>`)
    text.push(`${en ? 'Sources' : 'Източници'}: ${cited.map((s) => s.label.trim()).join('; ')}`)
  }
  if (issue.disclaimer.trim()) {
    html.push(`<p style="${quiet}">${inline(issue.disclaimer.trim())}</p>`)
    text.push(plain(issue.disclaimer.trim()))
  }

  // The footer. Written here so that it is in every message, whatever was edited.
  const unsubscribe = value('unsubscribe.url')
  const why = en
    ? `You are receiving this because you subscribed to the newsletter of ${dress.clinicName}.`
    : `Получавате това писмо, защото сте се абонирали за бюлетина на ${dress.clinicName}.`
  const stop = en ? 'Unsubscribe' : 'Отписване'
  const footerLines = [dress.clinicName, dress.address?.trim(), dress.footer?.trim()].filter(Boolean) as string[]
  const footerHtml =
    `<div style="max-width:560px;margin:12px auto 0;padding:0 24px;color:#6b6d68;font-size:12px;line-height:1.5">` +
    footerLines.map((line) => `<div>${esc(line)}</div>`).join('') +
    `<div style="margin-top:6px">${esc(why)}${unsubscribe ? ` <a href="${esc(unsubscribe)}" style="color:#6b6d68">${esc(stop)}</a>` : ''}</div></div>`

  const banner = dress.testBanner
    ? `<div style="max-width:560px;margin:0 auto 10px;padding:8px 12px;background:#fff4d6;border:1px solid #e0b100;border-radius:8px;font-size:13px;font-weight:700;color:#7a5b00">${esc(dress.testBanner)}</div>`
    : ''
  const subject = plain(issue.subject).replace(/\s+/g, ' ').trim()
  const preview = plain(issue.preview).replace(/\s+/g, ' ').trim()

  return {
    subject,
    preview,
    html:
      `<div style="background:#fbfbfa;padding:24px 12px;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b1c1a;font-size:15px">` +
      banner +
      `<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;border-top:4px solid ${color};padding:26px 24px">${html.join('')}</div>` +
      footerHtml +
      `</div>`,
    text: [...text, '—', ...footerLines, why, unsubscribe ? `${stop}: ${unsubscribe}` : ''].filter(Boolean).join('\n\n'),
    missing: [...missing],
  }
}

/** A stable fingerprint of what was rendered, kept with the delivery. */
export function renderHash(r: { subject: string; text: string }): string {
  let h = 2166136261
  for (const ch of `${r.subject}\n${r.text}`) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 16777619) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}
