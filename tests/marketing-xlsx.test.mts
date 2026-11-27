import assert from 'node:assert/strict'
import test from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { guessMapping, parseCsv, planPerformanceImport } from '../lib/marketing/csv.ts'
import { MAX_COLUMNS, MAX_ROWS, TableReadError, plainNumber, readTable, readXlsx, serialToDate, tableToCsv, writeXlsx, xlsxSheets } from '../lib/marketing/xlsx.ts'

/**
 * The .xlsx reader against workbooks built here, byte by byte, with a zip
 * writer of the test's own: so the reader is checked against the format, not
 * against the library's own writer.
 */

// ------------------------------------------------------------ a zip writer
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (b: Uint8Array) => {
  let c = 0xffffffff
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

interface Entry { name: string; data: string | Uint8Array; stored?: boolean; declaredSize?: number; flags?: number }
function zip(entries: Entry[]): Uint8Array {
  const parts: Buffer[] = []
  const dir: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const raw = typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : Buffer.from(e.data)
    const body = e.stored ? raw : deflateRawSync(raw)
    const name = Buffer.from(e.name, 'utf8')
    const size = e.declaredSize ?? raw.length
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(e.flags ?? 0, 6); head.writeUInt16LE(e.stored ? 0 : 8, 8)
    head.writeUInt32LE(crc32(raw), 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(size, 22); head.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(e.flags ?? 0, 8); central.writeUInt16LE(e.stored ? 0 : 8, 10)
    central.writeUInt32LE(crc32(raw), 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(size, 24); central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    parts.push(head, name, body)
    dir.push(central, name)
    offset += head.length + name.length + body.length
  }
  const dirBytes = Buffer.concat(dir)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(dirBytes.length, 12); end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...parts, dirBytes, end]))
}

// ------------------------------------------------------- a workbook builder
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
type Cell = string | number | boolean | null | { date: number } | { inline: string } | { rich: string[] } | { formulaText: string }
interface Book { sheets?: { name: string; rows: (Cell[] | null)[]; sparse?: boolean }[]; date1904?: boolean; stored?: boolean; prefix?: string }

function workbook(o: Book): Uint8Array {
  const sheets = o.sheets ?? [{ name: 'Sheet1', rows: [] }]
  const shared: string[] = []
  const runs = new Map<number, string[]>()
  const p = o.prefix ? `${o.prefix}:` : ''
  const sheetXml = sheets.map(({ rows, sparse }) => {
    const body = rows.map((row, r) => {
      if (!row) return ''
      const cells = row.map((v, c) => {
        if (v === null) return ''
        const ref = `${String.fromCharCode(65 + c)}${r + 1}`
        const at = sparse ? ` r="${ref}"` : c === 0 ? ` r="${ref}"` : ''
        if (typeof v === 'number') return `<${p}c${at}><${p}v>${v}</${p}v></${p}c>`
        if (typeof v === 'boolean') return `<${p}c${at} t="b"><${p}v>${v ? 1 : 0}</${p}v></${p}c>`
        if (typeof v === 'string') { shared.push(v); return `<${p}c${at} t="s"><${p}v>${shared.length - 1}</${p}v></${p}c>` }
        if ('date' in v) return `<${p}c${at} s="1"><${p}v>${v.date}</${p}v></${p}c>`
        if ('inline' in v) return `<${p}c${at} t="inlineStr"><${p}is><${p}t>${esc(v.inline)}</${p}t></${p}is></${p}c>`
        if ('formulaText' in v) return `<${p}c${at} t="str"><${p}f>CONCAT("a")</${p}f><${p}v>${esc(v.formulaText)}</${p}v></${p}c>`
        shared.push(v.rich.join('')); runs.set(shared.length - 1, v.rich)
        return `<${p}c${at} t="s"><${p}v>${shared.length - 1}</${p}v></${p}c>`
      }).join('')
      return `<${p}row r="${r + 1}">${cells}</${p}row>`
    }).join('')
    return `<?xml version="1.0"?><${p}worksheet xmlns${o.prefix ? `:${o.prefix}` : ''}="${NS}"><${p}sheetData>${body}</${p}sheetData></${p}worksheet>`
  })
  // Rich text: the same text, written as runs with a phonetic guide that is not part of it.
  const sst = `<?xml version="1.0"?><sst xmlns="${NS}">${shared.map((s, i) => {
    if (runs.has(i)) {
      return `<si>${runs.get(i)!.map((t, k) => `<r>${k ? '<rPr><b/></rPr>' : ''}<t xml:space="preserve">${esc(t)}</t></r>`).join('')}<rPh sb="0" eb="1"><t>PHONETIC</t></rPh></si>`
    }
    return `<si><t>${esc(s)}</t></si>`
  }).join('')}</sst>`
  const styles = `<?xml version="1.0"?><styleSheet xmlns="${NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy;@"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`
  const book = `<?xml version="1.0"?><workbook xmlns="${NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${o.date1904 ? '<workbookPr date1904="1"/>' : '<workbookPr/>'}<sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`
  const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`
  return zip([
    { name: '[Content_Types].xml', data: '<Types/>', stored: o.stored },
    { name: 'xl/workbook.xml', data: book, stored: o.stored },
    { name: 'xl/_rels/workbook.xml.rels', data: rels, stored: o.stored },
    { name: 'xl/sharedStrings.xml', data: sst, stored: o.stored },
    { name: 'xl/styles.xml', data: styles, stored: o.stored },
    ...sheetXml.map((x, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: x, stored: o.stored })),
  ])
}

const rejects = (fn: () => unknown, pattern: RegExp) => assert.throws(fn, (e: unknown) => e instanceof TableReadError && pattern.test(e.message))

// -------------------------------------------------------------- the tests
test('shared strings, inline strings, rich text, numbers, booleans and formula text read as the CSV would', () => {
  for (const stored of [false, true]) {
    const bytes = workbook({ stored, sheets: [{ name: 'Data', rows: [
      ['Name', 'Count', 'Ok', 'Note', 'Formula'],
      ['Ana & Co <1>', 1234, true, { inline: 'inline text' }, { formulaText: 'computed' }],
      [{ rich: ['Bold', ' and plain'] }, 0.1 + 0.2, false, { inline: 'Здравейте' }, null],
    ] }] })
    assert.deepEqual(readXlsx(bytes), [
      ['Name', 'Count', 'Ok', 'Note', 'Formula'],
      ['Ana & Co <1>', '1234', 'TRUE', 'inline text', 'computed'],
      ['Bold and plain', '0.3', 'FALSE', 'Здравейте', ''],
    ])
  }
})

test('numbers are plain decimals, and a three-place decimal cannot be read back as a thousands group', () => {
  assert.equal(plainNumber(1e21), '1000000000000000000000')
  assert.equal(plainNumber(1.5e-7), '0.00000015')
  assert.equal(plainNumber(-2.5e-3), '-0.0025')
  assert.equal(plainNumber(12.300000000000001), '12.3')
  assert.equal(plainNumber(12.345), '12.3450')
  assert.equal(plainNumber(1234), '1234')
  // Through the CSV reader's number rules, the decimal stays a decimal.
  const plan = planPerformanceImport([['Day', 'Campaign name', 'Amount spent', 'Impressions'], ['2026-01-01', 'X', plainNumber(12.345), '1000']], guessMapping(['Day', 'Campaign name', 'Amount spent', 'Impressions']))
  assert.equal(plan.rows[0].spend, 12.345)
})

test('dates follow the cell format and the workbook date system, 1900 and 1904', () => {
  // 46031 is 9 January 2026 in the 1900 system; the same day is 44569 in the 1904 system.
  assert.equal(serialToDate(46031, false), '2026-01-09')
  assert.equal(serialToDate(44569, true), '2026-01-09')
  assert.equal(serialToDate(1, false), '1900-01-01')
  assert.equal(serialToDate(61, false), '1900-03-01')
  assert.equal(serialToDate(0, true), '1904-01-01')
  const rows = (date1904: boolean, serial: number) => readXlsx(workbook({ date1904, sheets: [{ name: 'S', rows: [['Day', 'Plain'], [{ date: serial }, serial]] }] }))
  assert.deepEqual(rows(false, 46031), [['Day', 'Plain'], ['2026-01-09', '46031']])
  assert.deepEqual(rows(true, 44569), [['Day', 'Plain'], ['2026-01-09', '44569']])
  // A date and time is its date.
  assert.deepEqual(rows(false, 46031.75)[1][0], '2026-01-09')
})

test('empty cells and sparse rows: blank rows dropped, gaps kept, every row as wide as the widest', () => {
  const bytes = workbook({ sheets: [{ name: 'S', sparse: true, rows: [
    ['A', null, 'C'],
    null,
    [null, 'only B'],
    [null, null, null],
    ['x', null, null, null, 'E far'],
  ] }] })
  assert.deepEqual(readXlsx(bytes), [
    ['A', '', 'C', '', ''],
    ['', 'only B', '', '', ''],
    ['x', '', '', '', 'E far'],
  ])
})

test('namespace prefixes, the sheet order and a named sheet', () => {
  const bytes = workbook({ prefix: 'x', sheets: [{ name: 'First', rows: [['a'], ['1']] }, { name: 'Second', rows: [['b'], ['2']] }] })
  assert.deepEqual(xlsxSheets(bytes), { sheets: ['First', 'Second'], date1904: false })
  assert.deepEqual(readXlsx(bytes), [['a'], ['1']])
  assert.deepEqual(readXlsx(bytes, { sheet: 'Second' }), [['b'], ['2']])
  rejects(() => readXlsx(bytes, { sheet: 'Third' }), /no sheet called "Third"/)
})

const BG_HEADER = ['Ден', 'Име на кампанията', 'ИД на кампанията', 'Рекламен комплект', 'Име на рекламата', 'ИД на рекламата', 'Похарчена сума (BGN)', 'Импресии', 'Обхват', 'Кликвания върху връзката', 'Преглеждания на целевата страница', 'Резултати']

test('a Bulgarian Ads Manager style workbook plans exactly as the same sheet saved as CSV', () => {
  const ours = 'CA_SNAP_INV_A01_C01_H02_STATIC45_V01'
  const lines: Cell[][] = [
    [{ date: 46031 }, 'Лийдове София', 'cmp_1', 'Широка', ours, 'ad_1', 10.5, 1000, 800, 20, 15, 2],
    [{ date: 46032 }, 'Лийдове София', 'cmp_1', 'Широка', ours, 'ad_1', 1234.56, 12345, 9000, 25, 18, 3],
    [{ date: 46031 }, 'Лийдове София', 'cmp_1', 'Широка', 'Лятна промоция', 'ad_2', 5, 400, 300, 4, null, null],
    [{ date: 46031 }, 'Лийдове София', 'cmp_1', 'Широка', ours, 'ad_1', 11, 1100, 800, 21, 15, 2],
    [{ inline: '31.02.2026' }, 'Осведоменост', 'cmp_2', null, null, null, 1, 1, null, null, null, null],
  ]
  const xlsx = workbook({ sheets: [{ name: 'Raw Data Report', rows: [BG_HEADER, ...lines] }] })
  const csv = [
    BG_HEADER.join(';'),
    `09.01.2026;Лийдове София;cmp_1;Широка;${ours};ad_1;10,50;1000;800;20;15;2`,
    `10.01.2026;Лийдове София;cmp_1;Широка;${ours};ad_1;1 234,56;12.345;9000;25;18;3`,
    '09.01.2026;Лийдове София;cmp_1;Широка;Лятна промоция;ad_2;5;400;300;4;;',
    `09.01.2026;Лийдове София;cmp_1;Широка;${ours};ad_1;11;1100;800;21;15;2`,
    '31.02.2026;Осведоменост;cmp_2;;;;1;1;;;;',
  ].join('\r\n')

  const fromXlsx = readTable('report.xlsx', xlsx)
  const fromCsv = readTable('report.csv', new TextEncoder().encode(csv))
  assert.equal(fromXlsx.format, 'xlsx')
  assert.equal(fromCsv.format, 'csv')
  const mapping = guessMapping(fromXlsx.table[0])
  assert.deepEqual(mapping, guessMapping(fromCsv.table[0]))
  assert.deepEqual(Object.keys(mapping).sort(), ['ad', 'ad_id', 'adset', 'campaign', 'campaign_id', 'clicks', 'day', 'impressions', 'landing_views', 'platform_leads', 'reach', 'spend'])
  const a = planPerformanceImport(fromXlsx.table, mapping)
  const b = planPerformanceImport(fromCsv.table, mapping)
  assert.deepEqual(a, b)
  assert.equal(a.rows.length, 3)
  assert.equal(a.duplicates, 1)
  assert.deepEqual(a.errors, [{ line: 6, message: 'Date not understood: "31.02.2026"' }])
  assert.deepEqual(a.rows.map((r) => [r.day, r.adId, r.spend, r.impressions]), [['2026-01-09', 'ad_1', 11, 1100], ['2026-01-10', 'ad_1', 1234.56, 12345], ['2026-01-09', 'ad_2', 5, 400]])

  // The table carried between preview and confirmation comes back exactly, cells that look like formulas included.
  const odd = [['Name', 'Value; with semicolon'], ['-5', '+359 2 000'], ['=SUM(A1)', 'a "quoted", text\nover two lines'], ['@x', '']]
  assert.deepEqual(parseCsv(tableToCsv(odd)), odd)
  assert.deepEqual(parseCsv(tableToCsv(fromXlsx.table)), fromXlsx.table)
  const semis = [['a;b;c;d', 'x'], ['1', '2']]
  assert.deepEqual(parseCsv(tableToCsv(semis)), semis)
})

test('a CSV saved in the Windows Cyrillic code page is read as Cyrillic', () => {
  const bytes = new Uint8Array([...'Ден;Кампания\r\n'].map((c) => {
    const code = c.charCodeAt(0)
    return code >= 0x410 && code <= 0x44f ? code - 0x410 + 0xc0 : code
  }))
  assert.deepEqual(readTable('export.csv', bytes).table, [['Ден', 'Кампания']])
})

test('refusals: not a zip, .xls, encrypted, no worksheet, too many rows or columns, a zip bomb', () => {
  rejects(() => readXlsx(new TextEncoder().encode('Day,Spend\n')), /not an \.xlsx workbook/)
  const ole = new Uint8Array(1024)
  ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  rejects(() => readTable('old.xls', ole), /old-format Excel file \(\.xls\).*save it as \.xlsx or \.csv/)
  const encrypted = new Uint8Array(ole)
  encrypted.set([...'EncryptedPackage'].flatMap((c) => [c.charCodeAt(0), 0]), 600)
  rejects(() => readTable('locked.xlsx', encrypted), /password-protected/)
  rejects(() => readXlsx(zip([{ name: 'xl/workbook.xml', data: '<workbook/>', flags: 1 }])), /password-protected/)
  rejects(() => readXlsx(zip([{ name: 'xl/workbook.xml', data: `<workbook xmlns="${NS}"><sheets/></workbook>` }])), /no worksheet/)
  rejects(() => readXlsx(zip([{ name: 'word/document.xml', data: '<w/>' }])), /not an Excel workbook/)
  rejects(() => readXlsx(zip([{ name: 'xl/workbook.bin', data: 'x' }])), /\.xlsb/)
  rejects(() => readXlsx(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])), /archive directory is missing/)

  const tall: Cell[][] = [['n'], ...Array.from({ length: MAX_ROWS + 1 }, (_, i) => [i])]
  rejects(() => readXlsx(workbook({ sheets: [{ name: 'S', rows: tall }] })), /more than 50,000 rows/)
  assert.equal(readXlsx(workbook({ sheets: [{ name: 'S', rows: tall.slice(0, MAX_ROWS + 1) }] })).length, MAX_ROWS + 1)
  const wide = `<worksheet xmlns="${NS}"><sheetData><row r="1"><c r="GT1"><v>1</v></c></row></sheetData></worksheet>`
  rejects(() => readXlsx(zip([
    { name: 'xl/workbook.xml', data: `<workbook xmlns="${NS}"><sheets><sheet name="S" sheetId="1"/></sheets></workbook>` },
    { name: 'xl/worksheets/sheet1.xml', data: wide },
  ])), new RegExp(`more than ${MAX_COLUMNS} columns`))

  // Declared sizes add up to more than 30 MB: refused before anything is inflated.
  rejects(() => readXlsx(zip([{ name: 'xl/workbook.xml', data: '<workbook/>' }, { name: 'xl/worksheets/sheet1.xml', data: 'x', declaredSize: 31 * 1024 * 1024 }])), /more than 30 MB/)
  // A small entry that unpacks to far more than it declares stops at what it declared.
  const bomb = `<worksheet xmlns="${NS}"><sheetData>${'<row><c><v>1</v></c></row>'.repeat(20_000)}</sheetData></worksheet>`
  rejects(() => readXlsx(zip([
    { name: 'xl/workbook.xml', data: `<workbook xmlns="${NS}"><sheets><sheet name="S" sheetId="1"/></sheets></workbook>` },
    { name: 'xl/worksheets/sheet1.xml', data: bomb, declaredSize: 100 },
  ])), /unpacks to more than it says/)
})

test('writeXlsx makes a workbook the reader reads back, text never as a formula', () => {
  const rows = [['Name', 'Spend', 'Note'], ['Клиника "Усмивка" & Co', 12.5, '=HYPERLINK("x")'], ['second', 0, null]]
  const bytes = writeXlsx(rows, 'Template: one/two')
  assert.deepEqual(xlsxSheets(bytes).sheets, ['Template  one two'])
  assert.deepEqual(readXlsx(bytes), [['Name', 'Spend', 'Note'], ['Клиника "Усмивка" & Co', '12.5', '=HYPERLINK("x")'], ['second', '0', '']])
  const sheet = Buffer.from(bytes).toString('latin1')
  assert.ok(!sheet.includes('<f>'), 'no formula element is written')
})
