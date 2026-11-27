import { readFile } from 'node:fs/promises'
import path from 'node:path'
import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import type { ReportContent, ReportRow } from '../../../app/marketing/reports/build'
import { DEFINITIONS, fmtCount, fmtMoney, fmtRate } from '../metrics'

/**
 * A client report as a PDF file, drawn on the server. No browser: pdf-lib
 * writes the file, and a DejaVu Sans font shipped in the repository (with its
 * licence, beside it) carries the Bulgarian text, because the PDF standard
 * fonts have no Cyrillic.
 *
 * The report is built from two things only: the figures frozen when the
 * report was drawn up, and the client-facing commentary. The commentary is
 * passed through `publicCommentary`, which copies the four client-facing
 * fields and nothing else, so the team's internal notes cannot reach this
 * file by any route. `reportBlocks` is the whole content as plain blocks; the
 * renderer only lays those out, which is what lets a test read every word the
 * PDF will contain.
 */

export const FONT_DIR = path.join(process.cwd(), 'lib/marketing/pdf/fonts')
const PUBLIC_FIELDS = ['summary', 'learned', 'bottleneck', 'next_changes'] as const
export type PublicCommentary = Partial<Record<(typeof PUBLIC_FIELDS)[number], string>>

/** The client-facing commentary, and nothing else that happens to be stored beside it. */
export function publicCommentary(stored: Record<string, unknown> | null | undefined): PublicCommentary {
  const out: PublicCommentary = {}
  for (const key of PUBLIC_FIELDS) {
    const value = stored?.[key]
    if (typeof value === 'string' && value.trim()) out[key] = value
  }
  return out
}

export interface PdfReportInput {
  title: string
  status: 'draft' | 'in_review' | 'approved' | 'archived'
  content: ReportContent
  commentary: PublicCommentary
  /** YYYY-MM-DD: the day the file is produced. */
  generatedOn: string
}

export type Block =
  | { kind: 'title'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'question'; n: number; text: string }
  | { kind: 'figure'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'small'; text: string }
  | { kind: 'table'; columns: string[]; widths: number[]; rows: string[][] }
  | { kind: 'gap' }

export class ReportPdfError extends Error {}

const d = (iso: string | null | undefined): string =>
  iso ? new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Sofia' }) : '—'
const when = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Sofia' }) : '—'

export const isApproved = (status: PdfReportInput['status']): boolean => status === 'approved'
export const WATERMARK = 'DRAFT - not approved'

/** Everything the PDF says, in order. Pure. */
export function reportBlocks(input: PdfReportInput): Block[] {
  const { content, commentary } = input
  if (content.scope !== 'client' || !content.client) throw new ReportPdfError('An internal review across clients is not a client report and is not produced as a PDF.')
  const currency = content.client.currency
  const money = (v: number | null | undefined) => fmtMoney(v ?? null, currency)
  const m = content.metrics
  const known = content.crm === 'linked'
  const unknown = 'Not available for this period.'
  const of = (key: string) => DEFINITIONS[key]?.of ?? ''
  const out: Block[] = []
  const q = (n: number, text: string) => out.push({ kind: 'question', n, text })
  const words = (text: string | undefined, empty: string) => out.push({ kind: text?.trim() ? 'text' : 'small', text: text?.trim() ? text : empty })

  out.push(
    { kind: 'title', text: content.client.name },
    { kind: 'small', text: `Marketing report · ${d(content.period.from)} to ${d(content.period.to)}` },
    { kind: 'small', text: `Prepared by ClearAdvance · data as of ${when(content.generated_at)} · generated ${d(input.generatedOn)}` },
  )
  if (!isApproved(input.status)) out.push({ kind: 'small', text: `${WATERMARK}. This copy is ${input.status.replace('_', ' ')} and has not been approved for sending.` })
  out.push({ kind: 'gap' })
  if (commentary.summary) out.push({ kind: 'text', text: commentary.summary }, { kind: 'gap' })

  q(1, 'How much was invested')
  out.push({ kind: 'figure', text: content.delivery && content.sources.length ? money(m.spend) : '—' })
  out.push({ kind: 'small', text: [
    'Advertising spend as the ad platform reported it for the days in the period.',
    content.fees.included && m.total_cost !== null && m.total_cost !== undefined
      ? `Including agency fees${content.fees.confirmed ? '' : ' (terms on file, not yet confirmed)'}, the total marketing cost was ${money(m.total_cost)}.`
      : 'Agency fees are not included in this figure.',
    content.sources.length ? '' : 'No spend data is on file for this period.',
  ].filter(Boolean).join(' ') })

  q(2, 'How many enquiries')
  out.push({ kind: 'figure', text: known ? fmtCount(m.leads) : '—' })
  const unattributed = content.unattributed ? content.unattributed.no_identifier + content.unattributed.unknown_identifier : 0
  out.push({ kind: 'small', text: known
    ? `Enquiries recorded in the clinic's system that were created in the period. ${DEFINITIONS.cpl.label}: ${money(m.cpl)} (${of('cpl')}).${unattributed > 0 ? ` ${unattributed} of them could not be traced to a specific campaign and are counted here without being assigned to one.` : ''}`
    : unknown })

  q(3, 'How many qualified')
  out.push({ kind: 'figure', text: known ? fmtCount(content.outcomes?.qualified) : '—' })
  out.push({ kind: 'small', text: known ? `${fmtRate(m.qualification_rate)} of enquiries (${of('qualification_rate')}). ${DEFINITIONS.cpql.label}: ${money(m.cpql)}.` : unknown })

  q(4, 'Consultations booked')
  out.push({ kind: 'figure', text: known ? fmtCount(m.booked) : '—' })
  out.push({ kind: 'small', text: known ? `${fmtRate(m.booking_rate)} of enquiries (${of('booking_rate')}). ${DEFINITIONS.cpb.label}: ${money(m.cpb)}.` : unknown })

  q(5, 'Consultations attended')
  out.push({ kind: 'figure', text: known ? fmtCount(m.attended) : '—' })
  out.push({ kind: 'small', text: known ? `${fmtRate(m.attendance_rate)} of booked consultations (${of('attendance_rate')}). ${DEFINITIONS.cpa.label}: ${money(m.cpa)}.` : unknown })

  q(6, 'Patients who proceeded, where known')
  out.push({ kind: 'figure', text: known ? fmtCount(m.won) : '—' })
  out.push({ kind: 'small', text: known
    ? `Enquiries from this period recorded as having accepted treatment so far: ${fmtRate(m.acceptance_rate)} of attended consultations. Contracted treatment value recorded: ${fmtMoney(m.contracted ?? null, content.outcomes?.currency ?? currency)} (contracted, not collected). Decisions that have not been recorded are unknown, not counted as "did not proceed".`
    : unknown })
  if (content.maturity) out.push({ kind: 'small', text: content.maturity })

  q(7, 'What we learned')
  words(commentary.learned, 'Not written yet.')
  for (const e of content.experiments.filter((x) => x.learning?.trim())) {
    out.push({ kind: 'small', text: `${e.learning} (from the test "${e.title}"; ${e.design === 'controlled' ? 'controlled' : 'observational, not an A/B test'}, confidence ${e.confidence ?? 'not recorded'})` })
  }

  q(8, 'The current bottleneck')
  if (commentary.bottleneck?.trim() || !content.bottleneck) words(commentary.bottleneck, 'Not written yet.')
  if (content.bottleneck) out.push({ kind: 'small', text: `From the figures: the ${content.bottleneck.stage} stage is below the level we expect. ${content.bottleneck.text}` })

  q(9, 'What we are changing next')
  words(commentary.next_changes, 'Not written yet.')

  const table = (title: string, first: string, rows: ReportRow[], note?: string) => {
    if (!rows.length) return
    const c = (v: number | null) => (v === null ? '—' : fmtCount(v))
    out.push({ kind: 'gap' }, { kind: 'heading', text: title }, {
      kind: 'table',
      columns: [first, 'Spend', 'Impr.', 'Enquiries', 'Qualified', 'Booked', 'Attended', 'Proceeded'],
      // "Proceeded" needs the widest numeric column: at 1.2 it broke as "Proceede / d".
      widths: [3.0, 1.2, 1.2, 1.1, 1.1, 1, 1.1, 1.5],
      rows: rows.map((r) => [r.detail ? `${r.name} (${r.detail})` : r.name, money(r.spend), fmtCount(r.impressions), c(r.leads), c(r.qualified), c(r.booked), c(r.attended), c(r.won)]),
    })
    if (note) out.push({ kind: 'small', text: note })
  }
  table('Campaigns', 'Campaign', content.campaigns)
  table('Creative concepts', 'Concept', content.creatives, 'In the campaign and concept tables an enquiry is counted only where it can be traced to the exact ad or campaign, so these rows can add up to less than the totals above. Differences between concepts describe what was shown and what followed; the platform chose who saw which ad, so they are not a controlled comparison.')

  if (content.experiments.length) {
    out.push({ kind: 'gap' }, { kind: 'heading', text: 'Tests completed in the period' })
    for (const e of content.experiments) {
      out.push({ kind: 'text', text: e.title })
      out.push({ kind: 'small', text: `${e.design === 'controlled' ? 'Controlled test' : 'Observational (the platform chose who saw which ad; not an A/B test)'} · evidence ${e.evidence_status?.replaceAll('_', ' ') ?? 'not recorded'} · confidence ${e.confidence ?? 'not recorded'}` })
      if (e.result) out.push({ kind: 'small', text: e.result })
    }
  }

  out.push({ kind: 'gap' }, { kind: 'heading', text: 'How these figures are defined' })
  out.push({ kind: 'small', text: `Period: ${d(content.period.from)} to ${d(content.period.to)}. Data as of ${when(content.generated_at)}${content.latest_day ? `; latest day of delivery data on file ${d(content.latest_day)}` : '; no delivery data on file for the period'}.` })
  out.push({ kind: 'small', text: 'Spend, impressions and clicks are counted on the day they happened. Enquiries and everything after them are counted for enquiries created in the period, whenever their outcome was recorded.' })
  const used = ['cpl', 'qualification_rate', 'cpql', 'booking_rate', 'cpb', 'attendance_rate', 'cpa', 'acceptance_rate', 'contracted']
  out.push({ kind: 'table', columns: ['Figure', 'What it is (of what)'], widths: [1.2, 3], rows: used.map((k) => [DEFINITIONS[k].label, DEFINITIONS[k].of]) })

  out.push({ kind: 'gap' }, { kind: 'heading', text: 'What is missing from these figures' })
  const notes = [...content.warnings, ...(content.campaigns_active.length ? [`Campaigns in the period: ${content.campaigns_active.map((c) => c.name).join(', ')}.`] : []), '"—" means a figure is not available. It never means zero.']
  for (const w of notes) out.push({ kind: 'small', text: w })
  return out
}

// ------------------------------------------------------------- rendering
const A4: [number, number] = [595.28, 841.89]
const MARGIN = 50
const INK = rgb(0.1, 0.11, 0.13)
const MUTED = rgb(0.38, 0.4, 0.44)
const LINE = rgb(0.85, 0.86, 0.88)

/** Characters a font file cannot draw become a plain equivalent or go, so a stray emoji in commentary cannot stop a report. */
function clean(text: string, font: PDFFont): string {
  const plain = text.replace(/[   ]/g, ' ').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
  const set = new Set(font.getCharacterSet())
  return [...plain].map((ch) => (ch === '\n' || set.has(ch.codePointAt(0)!) ? ch : '?')).join('')
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(/ +/)) {
      const candidate = line ? `${line} ${word}` : word
      if (font.widthOfTextAtSize(candidate, size) <= width) { line = candidate; continue }
      if (line) lines.push(line)
      // A word longer than the line (a long link) is broken where it has to be.
      let rest = word
      while (font.widthOfTextAtSize(rest, size) > width) {
        let cut = rest.length - 1
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut--
        lines.push(rest.slice(0, cut))
        rest = rest.slice(cut)
      }
      line = rest
    }
    lines.push(line)
  }
  return lines
}

export async function loadFonts(dir = FONT_DIR): Promise<{ regular: Uint8Array; bold: Uint8Array }> {
  const [regular, bold] = await Promise.all([readFile(path.join(dir, 'DejaVuSans.ttf')), readFile(path.join(dir, 'DejaVuSans-Bold.ttf'))])
  return { regular: new Uint8Array(regular), bold: new Uint8Array(bold) }
}

export async function renderReportPdf(input: PdfReportInput, fonts?: { regular: Uint8Array; bold: Uint8Array }): Promise<Uint8Array> {
  const blocks = reportBlocks(input)
  const files = fonts ?? (await loadFonts())
  const pdf = await PDFDocument.create()
  pdf.registerFontkit(fontkit)
  const regular = await pdf.embedFont(files.regular, { subset: true })
  const bold = await pdf.embedFont(files.bold, { subset: true })
  const client = input.content.client!
  pdf.setTitle(`${client.name} - marketing report ${input.content.period.from} to ${input.content.period.to}`)
  pdf.setAuthor('ClearAdvance')
  pdf.setProducer('ClearAdvance Marketing OS')
  pdf.setSubject(isApproved(input.status) ? 'Approved marketing report' : WATERMARK)
  pdf.setCreationDate(new Date(`${input.generatedOn}T12:00:00Z`))

  const width = A4[0] - 2 * MARGIN
  const bottom = MARGIN + 28
  let page: PDFPage = pdf.addPage(A4)
  let y = A4[1] - MARGIN
  const room = (h: number) => {
    if (y - h < bottom) {
      page = pdf.addPage(A4)
      y = A4[1] - MARGIN
    }
  }
  const lines = (text: string, font: PDFFont, size: number, color = INK, indent = 0, leading = 1.35) => {
    for (const l of wrap(clean(text, font), font, size, width - indent)) {
      room(size * leading)
      page.drawText(l, { x: MARGIN + indent, y: y - size, size, font, color })
      y -= size * leading
    }
  }

  for (const b of blocks) {
    switch (b.kind) {
      case 'title': lines(b.text, bold, 20, INK, 0, 1.3); break
      case 'heading': room(30); y -= 4; lines(b.text, bold, 12); y -= 2; break
      case 'question': {
        room(60)
        y -= 8
        page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + width, y }, thickness: 0.5, color: LINE })
        y -= 6
        lines(`${b.n}  ${b.text}`, bold, 11)
        break
      }
      case 'figure': lines(b.text, bold, 18, INK, 0, 1.25); break
      case 'text': lines(b.text, regular, 10, INK, 0, 1.45); y -= 2; break
      case 'small': lines(b.text, regular, 8.5, MUTED, 0, 1.4); y -= 2; break
      case 'gap': y -= 8; break
      case 'table': {
        const total = b.widths.reduce((s, w) => s + w, 0)
        const cols = b.widths.map((w) => (w / total) * width)
        const size = 8
        const row = (cells: string[], font: PDFFont, color = INK) => {
          const wrapped = cells.map((c, i) => wrap(clean(c, font), font, size, cols[i] - 6))
          const h = Math.max(...wrapped.map((w) => w.length)) * size * 1.3 + 6
          room(h)
          let x = MARGIN
          wrapped.forEach((cellLines, i) => {
            cellLines.forEach((l, k) => page.drawText(l, { x: x + 2, y: y - 3 - size - k * size * 1.3, size, font, color }))
            x += cols[i]
          })
          y -= h
          page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + width, y }, thickness: 0.4, color: LINE })
        }
        room(40)
        row(b.columns, bold, MUTED)
        for (const r of b.rows) row(r, regular)
        y -= 4
        break
      }
    }
  }

  // Footer, page numbers and, on anything not approved, the watermark: drawn last, on every page.
  const pages = pdf.getPages()
  const footer = clean(`Prepared by ClearAdvance · ${client.name} · ${input.content.period.from} to ${input.content.period.to}`, regular)
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: MARGIN, y: MARGIN + 14 }, end: { x: A4[0] - MARGIN, y: MARGIN + 14 }, thickness: 0.4, color: LINE })
    p.drawText(footer.length > 110 ? `${footer.slice(0, 107)}...` : footer, { x: MARGIN, y: MARGIN, size: 7.5, font: regular, color: MUTED })
    const label = `Page ${i + 1} of ${pages.length}`
    p.drawText(label, { x: A4[0] - MARGIN - regular.widthOfTextAtSize(label, 7.5), y: MARGIN, size: 7.5, font: regular, color: MUTED })
    if (!isApproved(input.status)) {
      p.drawText(WATERMARK, { x: 105, y: 230, size: 46, font: bold, color: rgb(0.85, 0.2, 0.15), opacity: 0.16, rotate: degrees(40) })
      p.drawText(`${WATERMARK.toUpperCase()} - NOT FOR SENDING`, { x: MARGIN, y: A4[1] - MARGIN + 18, size: 8, font: bold, color: rgb(0.7, 0.15, 0.1) })
    }
  })
  return pdf.save()
}
