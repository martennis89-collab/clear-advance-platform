import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PDFDocument, PDFDict, PDFName } from 'pdf-lib'
import type { ReportContent } from '../app/marketing/reports/build.ts'
import { ALL_EXPORT_COLUMNS } from '../lib/marketing/exports.ts'
import { FONT_DIR, ReportPdfError, WATERMARK, loadFonts, publicCommentary, renderReportPdf, reportBlocks, type Block, type PdfReportInput } from '../lib/marketing/pdf/report.ts'

/**
 * The client report PDF, drawn from a frozen snapshot. The figures here are a
 * fixture shaped like a stored report; nothing is read from a database.
 */

const content = (o: Partial<ReportContent> = {}): ReportContent => ({
  version: 1, generated_at: '2026-11-02T08:30:00.000Z', scope: 'client',
  client: { code: 'SNAP', name: 'Дентален център „Усмивка“', currency: 'BGN' },
  period: { from: '2026-10-01', to: '2026-10-31' }, crm: 'linked',
  metrics: { spend: 1234.5, leads: 40, cpl: 30.86, qualification_rate: 0.5, cpql: 61.7, booked: 12, booking_rate: 0.3, cpb: 102.9, attended: 9, attendance_rate: 0.75, cpa: 137.2, won: 3, acceptance_rate: 0.333, contracted: 12000 },
  delivery: { spend: 1234.5, impressions: 98000, reach: 40000, clicks: 900, landingViews: 600, platformLeads: 35 },
  outcomes: { leads: 40, contacted: 35, qualified: 20, booked: 12, attended: 9, won: 3, lost: 2, salesCount: 3, salesMinor: 1200000, currency: 'BGN' },
  attributed_leads: 34, fees: { included: false, confirmed: false, retainer: 0, fee_per_booking: 0 },
  sources: ['import'], source_counts: { manual: 0, import: 31, sync: 0 }, latest_day: '2026-10-31',
  warnings: ['Landing page views were not reported for two days.'], maturity: null,
  bottleneck: { stage: 'booking', text: 'Enquiries are not becoming bookings.' },
  campaigns_active: [{ name: 'Лийдове София', status: 'published', platform: 'meta' }],
  campaigns: Array.from({ length: 40 }, (_, i) => ({ name: `Кампания ${i + 1} с доста дълго име, което трябва да се пренесе на нов ред`, detail: 'published', sources: ['import' as const], spend: 30 + i, impressions: 2000 + i, clicks: 20, leads: i % 3 ? 1 : null, qualified: 0, booked: 0, attended: 0, won: 0 })),
  creatives: [{ name: 'Срещата', detail: 'INV-A01-C01', sources: ['import'], spend: 500, impressions: 40000, clicks: 300, leads: 14, qualified: 8, booked: 5, attended: 4, won: 1 }],
  unattributed: { no_identifier: 4, unknown_identifier: 2 },
  experiments: [{ id: 'e1', title: 'Hook test', category: 'hook', design: 'observational', evidence_status: 'promising', confidence: 'low', result: 'Hook A had more bookings.', decision: null, learning: 'Професионалната увереност води до повече записвания.', evaluated_at: '2026-10-20', variants: [] }],
  clients: [],
  ...o,
})

const INTERNAL_NOTE = 'INTERNAL: the clinic owner is difficult, push the retainer'
const stored = {
  summary: 'Октомври беше добър месец: повече записани консултации при същия бюджет.',
  learned: 'Видеото с лекар води до по-качествени запитвания.',
  bottleneck: 'Записването след първото обаждане.',
  next_changes: 'Нова кука и по-бързо обаждане.',
  internal_notes: INTERNAL_NOTE,
}
const input = (o: Partial<PdfReportInput> = {}): PdfReportInput => ({ title: 'October', status: 'approved', content: content(), commentary: publicCommentary(stored), generatedOn: '2026-11-03', ...o })
const words = (blocks: Block[]) => blocks.flatMap((b) => (b.kind === 'table' ? [...b.columns, ...b.rows.flat()] : 'text' in b ? [b.text] : []))

test('the nine questions, in order, with definitions, dates, freshness and warnings', () => {
  const blocks = reportBlocks(input())
  assert.deepEqual(blocks.filter((b) => b.kind === 'question').map((b) => (b as { n: number; text: string }).text), [
    'How much was invested', 'How many enquiries', 'How many qualified', 'Consultations booked', 'Consultations attended',
    'Patients who proceeded, where known', 'What we learned', 'The current bottleneck', 'What we are changing next',
  ])
  const text = words(blocks).join('\n')
  assert.match(text, /Prepared by ClearAdvance · data as of 2 Nov 2026/)
  assert.match(text, /1 Oct 2026 to 31 Oct 2026/)
  assert.match(text, /qualified as a share of enquiries/)
  assert.match(text, /attended as a share of booked consultations/)
  assert.match(text, /Landing page views were not reported/)
  assert.match(text, /"—" means a figure is not available/)
  assert.match(text, /Професионалната увереност/)
  assert.match(text, /observational, not an A\/B test/)
  assert.ok(!/DRAFT/.test(text), 'an approved report says nothing about a draft')
})

test('internal notes never reach the generator', () => {
  const commentary = publicCommentary(stored)
  assert.deepEqual(Object.keys(commentary).sort(), ['bottleneck', 'learned', 'next_changes', 'summary'])
  assert.ok(!JSON.stringify(commentary).includes(INTERNAL_NOTE))
  // Even handed the raw stored object, the blocks hold only the four client-facing fields.
  const raw = reportBlocks(input({ commentary: stored as unknown as PdfReportInput['commentary'] }))
  assert.ok(!words(raw).some((w) => w.includes(INTERNAL_NOTE)))
})

test('an internal review across clients is not produced as a client PDF', () => {
  assert.throws(() => reportBlocks(input({ content: content({ scope: 'internal', client: null }) })), ReportPdfError)
})

test('the PDF parses, is A4 with several pages, embeds the font and renders Bulgarian', async () => {
  const fonts = await loadFonts()
  assert.ok(FONT_DIR.endsWith('lib/marketing/pdf/fonts'))
  assert.ok((await readFile(`${FONT_DIR}/LICENSE-DejaVu.txt`, 'utf8')).includes('Bitstream'))
  const bytes = await renderReportPdf(input(), fonts)
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), '%PDF-')
  const doc = await PDFDocument.load(bytes)
  assert.ok(doc.getPageCount() >= 2, 'forty campaign rows run onto a second page')
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize()
    assert.deepEqual([Math.round(width), Math.round(height)], [595, 842])
  }
  assert.equal(doc.getAuthor(), 'ClearAdvance')
  assert.equal(doc.getSubject(), 'Approved marketing report')
  const descriptors = doc.context.enumerateIndirectObjects().map(([, o]) => o)
    .filter((o): o is PDFDict => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('FontDescriptor'))
  assert.ok(descriptors.length >= 2, 'regular and bold')
  for (const f of descriptors) {
    assert.ok(f.get(PDFName.of('FontFile2')), 'the TrueType font file itself is embedded')
    assert.match(String(f.get(PDFName.of('FontName'))), /DejaVuSans/)
  }
})

const watermarked = (doc: PDFDocument) => doc.getPages().map((p) => {
  const states = p.node.Resources()?.lookup(PDFName.of('ExtGState'))
  return states instanceof PDFDict && states.keys().length > 0
})

test('only an approved report is without the watermark; a draft carries it on every page', async () => {
  const fonts = await loadFonts()
  const approved = await PDFDocument.load(await renderReportPdf(input(), fonts))
  assert.ok(watermarked(approved).every((w) => !w))
  for (const status of ['draft', 'in_review', 'archived'] as const) {
    const doc = await PDFDocument.load(await renderReportPdf(input({ status }), fonts))
    assert.equal(doc.getSubject(), WATERMARK)
    assert.ok(watermarked(doc).every(Boolean), `${status}: every page is marked`)
    assert.ok(words(reportBlocks(input({ status }))).some((w) => w.startsWith(WATERMARK)))
  }
})

test('text a font cannot draw does not stop the report', async () => {
  const bytes = await renderReportPdf(input({ commentary: { summary: 'Добре 😀 \u0007 done' } }), await loadFonts())
  assert.ok((await PDFDocument.load(bytes)).getPageCount() >= 1)
})

test('no export carries a patient-level field', () => {
  const forbidden = /(phone|e-?mail|patient_name|first_?name|last_?name|full_?name|lead_id|lead_name|person|telephone|mobile|address|birth)/i
  for (const [name, columns] of Object.entries(ALL_EXPORT_COLUMNS)) {
    for (const column of columns) {
      assert.ok(!forbidden.test(column), `${name}: ${column}`)
      assert.notEqual(column, 'name', `${name}: a bare "name" column would be ambiguous`)
    }
  }
})
