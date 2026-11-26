import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { parseCsv } from './csv'

/**
 * Reading and writing .xlsx without a dependency.
 *
 * An .xlsx file is a ZIP archive of XML. Everything an import needs from it is
 * four parts: the workbook (which sheets, in which order, and whether dates
 * count from 1900 or 1904), the shared strings, the styles (a number is only a
 * date because its cell's format says so) and one worksheet. That is a few
 * hundred lines, where a spreadsheet library would be the largest thing on the
 * server for one screen.
 *
 * The output is exactly what `parseCsv` returns for the same sheet saved as
 * CSV: one string per cell, dates as YYYY-MM-DD, numbers as plain decimals,
 * blank rows dropped and short rows padded. Everything after reading is
 * therefore one code path whichever kind of file a person chose.
 *
 * A file from outside is untrusted. Sizes are checked from the archive's own
 * directory before anything is inflated, and inflating is capped at the size
 * declared, so a small file cannot unpack into gigabytes.
 */

export class TableReadError extends Error {}

export const MAX_ROWS = 50_000
export const MAX_COLUMNS = 200
export const MAX_UNCOMPRESSED = 30 * 1024 * 1024

// ------------------------------------------------------------------- zip
interface ZipEntry { name: string; method: number; flags: number; compressed: number; size: number; offset: number }

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8)
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0

const isZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05) && (b[3] === 0x04 || b[3] === 0x06)
const isOle = (b: Uint8Array) => b.length >= 8 && [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((x, i) => b[i] === x)

function directory(bytes: Uint8Array): ZipEntry[] {
  // The end-of-directory record is in the last 22 bytes plus a comment of up to 64 KB.
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i--) {
    if (u32(bytes, i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new TableReadError('The file is not a readable .xlsx workbook (its archive directory is missing). Open it in Excel and save it again as .xlsx, or as .csv.')
  const count = u16(bytes, eocd + 10)
  const start = u32(bytes, eocd + 16)
  if (count === 0xffff || start === 0xffffffff) throw new TableReadError('The workbook is too large to read here. Save the sheet you need as .csv.')
  const entries: ZipEntry[] = []
  let p = start
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || u32(bytes, p) !== 0x02014b50) throw new TableReadError('The workbook is damaged. Open it in Excel and save it again.')
    const nameLength = u16(bytes, p + 28)
    entries.push({
      flags: u16(bytes, p + 8), method: u16(bytes, p + 10), compressed: u32(bytes, p + 20), size: u32(bytes, p + 24),
      offset: u32(bytes, p + 42), name: new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLength)),
    })
    p += 46 + nameLength + u16(bytes, p + 30) + u16(bytes, p + 32)
  }
  if (entries.some((e) => e.flags & 1)) throw new TableReadError('The workbook is password-protected. Remove the password in Excel, save it, and choose it again.')
  // Declared sizes are checked before a single byte is inflated: this is the zip-bomb guard.
  const declared = entries.reduce((n, e) => n + e.size, 0)
  if (declared > MAX_UNCOMPRESSED) throw new TableReadError('The workbook unpacks to more than 30 MB. Save only the sheet you need, as .xlsx or .csv.')
  return entries
}

function inflate(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  const p = entry.offset
  if (p + 30 > bytes.length || u32(bytes, p) !== 0x04034b50) throw new TableReadError('The workbook is damaged. Open it in Excel and save it again.')
  const start = p + 30 + u16(bytes, p + 26) + u16(bytes, p + 28)
  const data = bytes.subarray(start, start + entry.compressed)
  if (entry.method === 0) {
    if (data.length !== entry.size) throw new TableReadError('The workbook is damaged. Open it in Excel and save it again.')
    return data
  }
  if (entry.method !== 8) throw new TableReadError('The workbook uses a compression this reader does not know. Save it again from Excel as .xlsx, or as .csv.')
  try {
    // Capped at the declared size (plus nothing): an entry that lies about its size stops here rather than filling memory.
    const out = inflateRawSync(data, { maxOutputLength: Math.max(entry.size, 1) })
    if (out.length !== entry.size) throw new Error('size')
    return out
  } catch {
    throw new TableReadError('The workbook is damaged or unpacks to more than it says. Open it in Excel and save it again.')
  }
}

class Archive {
  private entries: Map<string, ZipEntry>
  constructor(private bytes: Uint8Array) {
    this.entries = new Map(directory(bytes).map((e) => [e.name.replace(/^\/+/, ''), e]))
  }
  has(name: string) { return this.entries.has(name) }
  text(name: string): string | null {
    const entry = this.entries.get(name)
    return entry ? new TextDecoder().decode(inflate(this.bytes, entry)) : null
  }
}

// ------------------------------------------------------------------- xml
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
  if (e[0] === '#') {
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  }
  return ENTITIES[e.toLowerCase()] ?? ''
})

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    const key = m[1].includes(':') && !m[1].startsWith('r:') ? m[1].split(':').at(-1)! : m[1]
    out[key] = decode(m[3] ?? m[4] ?? '')
  }
  return out
}

// Producers other than Excel write namespace prefixes (<x:row>); every element is matched with or without one.
const el = (name: string) => `(?:[\\w-]+:)?${name}`

/**
 * Every <name> element in a piece of XML, with its attributes and its body
 * (null when it closes itself). Linear in the length of the text: it splits on
 * the closing tag rather than asking a regular expression to find each one,
 * because a file that never closes its tags would otherwise make every match
 * scan to the end, and a 30 MB sheet of those would hold the server for hours.
 * Elements of the same name are never nested in the parts read here.
 */
function* elements(xml: string, name: string): Generator<{ attrs: string; body: string | null }> {
  const pieces = xml.split(new RegExp(`</${el(name)}\\s*>`))
  const open = new RegExp(`<${el(name)}(?=[\\s/>])([^>]*)>`, 'g')
  for (let i = 0; i < pieces.length; i++) {
    const openers = [...pieces[i].matchAll(open)]
    for (let k = 0; k < openers.length; k++) {
      const m = openers[k]
      if (m[1].endsWith('/')) { yield { attrs: m[1].slice(0, -1), body: null }; continue }
      // Only the last opener before a closing tag owns it; any other was never closed and is empty.
      const owns = k === openers.length - 1 && i < pieces.length - 1
      yield { attrs: m[1], body: owns ? pieces[i].slice(m.index! + m[0].length) : '' }
    }
  }
}

const first = (xml: string, name: string): string | undefined => {
  for (const e of elements(xml, name)) return e.body ?? ''
  return undefined
}

/** The visible text of a string item: plain <t>, or the runs of rich text. Phonetic guides (<rPh>) are not part of the text. */
function itemText(xml: string): string {
  const opener = new RegExp(`<${el('rPh')}(?=[\\s/>])`)
  const withoutPhonetic = xml.split(new RegExp(`</${el('rPh')}\\s*>`)).map((piece) => {
    const at = piece.search(opener)
    return at < 0 ? piece : piece.slice(0, at)
  }).join('')
  let out = ''
  for (const t of elements(withoutPhonetic, 't')) out += decode(t.body ?? '')
  return out
}

// --------------------------------------------------------------- numbers
/** A finite number as a plain decimal: no exponent, no binary noise ("12.300000000000001" is 12.3). */
export function plainNumber(n: number): string {
  if (!Number.isFinite(n)) return ''
  const rounded = Number(n.toPrecision(15))
  let s = String(rounded)
  if (/e/i.test(s)) {
    const [mantissa, exp] = s.split(/e/i)
    const e = Number(exp)
    const [int, frac = ''] = mantissa.replace('-', '').split('.')
    const digits = int + frac
    const point = int.length + e
    s = point <= 0 ? `0.${'0'.repeat(-point)}${digits}` : point >= digits.length ? digits + '0'.repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`
    s = s.replace(/^0+(?=\d)/, '')
    if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
    if (rounded < 0) s = `-${s}`
  }
  // The CSV reader takes "12.345" as twelve thousand three hundred and forty-five, as a Bulgarian sheet would mean it.
  // A cell's number is never grouped, so three decimal places get a fourth zero and stay the decimal they are.
  if (/^-?[1-9]\d{0,2}\.\d{3}$/.test(s)) s += '0'
  return s
}

const DAY_MS = 86_400_000
/** A serial day number as YYYY-MM-DD in the workbook's date system. */
export function serialToDate(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return null
  const whole = Math.floor(serial + 1e-9)
  // 1900 system: Excel counts a 29 February 1900 that never was, so from day 61 the count is one ahead of the calendar.
  if (!date1904 && whole === 60) return '1900-02-29'
  const base = date1904 ? Date.UTC(1904, 0, 1) : whole < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30)
  return new Date(base + whole * DAY_MS).toISOString().slice(0, 10)
}

// Built-in number formats that are dates (ECMA-376 18.8.30, plus the East Asian ids Excel also uses).
const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58])

/** Whether a custom format code shows a date: it has a day, month or year part outside quotes, escapes and [colour] brackets. */
export function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '').replace(/_./g, '').replace(/\*./g, '')
  return /[dmy]/i.test(bare) && !/^general$/i.test(bare.trim())
}

function dateStyles(styles: string | null): Set<number> {
  const out = new Set<number>()
  if (!styles) return out
  const custom = new Map<number, string>()
  for (const m of styles.matchAll(new RegExp(`<${el('numFmt')}\\b([^>]*)/?>`, 'g'))) {
    const a = attrs(m[1])
    custom.set(Number(a.numFmtId), a.formatCode ?? '')
  }
  const xfs = first(styles, 'cellXfs') ?? ''
  let index = 0
  for (const m of xfs.matchAll(new RegExp(`<${el('xf')}\\b([^>]*?)(/>|>)`, 'g'))) {
    const id = Number(attrs(m[1]).numFmtId ?? 0)
    if (DATE_FORMAT_IDS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!))) out.add(index)
    index++
  }
  return out
}

// ------------------------------------------------------------------ cells
function columnIndex(ref: string): number | null {
  const letters = /^([A-Z]{1,3})\d*$/i.exec(ref)?.[1]
  if (!letters) return null
  let n = 0
  for (const c of letters.toUpperCase()) n = n * 26 + (c.charCodeAt(0) - 64)
  return n - 1
}

export interface Workbook { sheets: string[]; date1904: boolean }

function workbookOf(archive: Archive): { book: Workbook; paths: Map<string, string> } {
  if (!archive.has('xl/workbook.xml')) {
    if (archive.has('xl/workbook.bin')) throw new TableReadError('This is a binary Excel workbook (.xlsb). Save it as .xlsx or .csv and choose it again.')
    if (archive.has('content.xml')) throw new TableReadError('This is an OpenDocument spreadsheet (.ods). Save it as .xlsx or .csv and choose it again.')
    throw new TableReadError('The file is a ZIP archive but not an Excel workbook. Choose an .xlsx or .csv file.')
  }
  const workbook = archive.text('xl/workbook.xml')!
  const rels = archive.text('xl/_rels/workbook.xml.rels') ?? ''
  const targets = new Map<string, string>()
  for (const m of rels.matchAll(new RegExp(`<${el('Relationship')}\\b([^>]*)/?>`, 'g'))) {
    const a = attrs(m[1])
    if (!a.Id || !a.Target) continue
    const target = a.Target.startsWith('/') ? a.Target.slice(1) : `xl/${a.Target}`.replace(/\/\.\//g, '/')
    targets.set(a.Id, target.replace(/[^/]+\/\.\.\//g, ''))
  }
  const pr = new RegExp(`<${el('workbookPr')}\\b([^>]*)/?>`).exec(workbook)
  const flag = pr ? attrs(pr[1]).date1904 : undefined
  const sheets: string[] = []
  const paths = new Map<string, string>()
  let n = 0
  for (const m of workbook.matchAll(new RegExp(`<${el('sheet')}\\b([^>]*)/?>`, 'g'))) {
    n++
    const a = attrs(m[1])
    const name = a.name ?? `Sheet${n}`
    const path = (a['r:id'] && targets.get(a['r:id'])) || `xl/worksheets/sheet${n}.xml`
    sheets.push(name)
    paths.set(name, path)
  }
  return { book: { sheets, date1904: flag === '1' || flag === 'true' }, paths }
}

/** Which sheets a workbook has, in their order. */
export function xlsxSheets(bytes: Uint8Array): Workbook {
  if (!isZip(bytes)) throw notWorkbook(bytes)
  return workbookOf(new Archive(bytes)).book
}

function notWorkbook(bytes: Uint8Array): TableReadError {
  if (isOle(bytes)) return oleError(bytes)
  return new TableReadError('The file is not an .xlsx workbook. Choose an .xlsx or .csv file.')
}

function oleError(bytes: Uint8Array): TableReadError {
  // An .xlsx with a password to open is stored as an encrypted package inside the old container format.
  const marker = new Uint8Array([...'EncryptedPackage'].flatMap((c) => [c.charCodeAt(0), 0]))
  const window = bytes.subarray(0, Math.min(bytes.length, 4 * 1024 * 1024))
  outer: for (let i = 0; i + marker.length <= window.length; i++) {
    for (let j = 0; j < marker.length; j++) if (window[i + j] !== marker[j]) continue outer
    return new TableReadError('The workbook is password-protected. Remove the password in Excel, save it as .xlsx, and choose it again.')
  }
  return new TableReadError('This is an old-format Excel file (.xls). Open it in Excel and save it as .xlsx or .csv, then choose it again.')
}

/**
 * The first worksheet, or the one named, as rows of strings. Shaped like
 * parseCsv: blank rows are left out, every row is as wide as the widest, and
 * an empty cell is ''.
 */
export function readXlsx(bytes: Uint8Array, options: { sheet?: string } = {}): string[][] {
  if (!isZip(bytes)) throw notWorkbook(bytes)
  const archive = new Archive(bytes)
  const { book, paths } = workbookOf(archive)
  if (!book.sheets.length) throw new TableReadError('The workbook has no worksheet.')
  const name = options.sheet ?? book.sheets[0]
  const path = paths.get(name)
  if (!path) throw new TableReadError(`The workbook has no sheet called "${name}". Its sheets: ${book.sheets.join(', ')}.`)
  const sheet = archive.text(path)
  if (sheet === null) throw new TableReadError('The workbook has no worksheet data. Save it again from Excel.')
  if (!new RegExp(`<${el('worksheet')}\\b`).test(sheet)) throw new TableReadError(`"${name}" is not a worksheet (it may be a chart). Move the data to the first sheet.`)

  const shared: string[] = []
  const sst = archive.text('xl/sharedStrings.xml')
  if (sst) for (const si of elements(sst, 'si')) shared.push(si.body === null ? '' : itemText(si.body))
  const dates = dateStyles(archive.text('xl/styles.xml'))

  const rows: string[][] = []
  let width = 0
  for (const r of elements(sheet, 'row')) {
    if (r.body === null) continue
    const cells: string[] = []
    let next = 0
    for (const c of elements(r.body, 'c')) {
      const a = attrs(c.attrs)
      const index = (a.r ? columnIndex(a.r) : null) ?? next
      next = index + 1
      if (index >= MAX_COLUMNS) throw new TableReadError(`The sheet has more than ${MAX_COLUMNS} columns. Remove the columns you do not need, or export fewer.`)
      const body = c.body ?? ''
      const raw = first(body, 'v')
      let value = ''
      switch (a.t) {
        case 's': value = shared[Number(raw)] ?? ''; break
        case 'inlineStr': value = itemText(first(body, 'is') ?? ''); break
        case 'str': value = decode(raw ?? ''); break
        case 'b': value = raw === undefined ? '' : raw.trim() === '1' ? 'TRUE' : 'FALSE'; break
        case 'e': value = decode(raw ?? ''); break
        case 'd': value = decode(raw ?? '').slice(0, 10); break
        default: {
          if (raw === undefined || raw.trim() === '') break
          const n = Number(raw)
          if (!Number.isFinite(n)) { value = decode(raw); break }
          value = a.s !== undefined && dates.has(Number(a.s)) ? serialToDate(n, book.date1904) ?? plainNumber(n) : plainNumber(n)
        }
      }
      if (value !== '') {
        while (cells.length < index) cells.push('')
        cells[index] = value
      }
    }
    if (cells.some((x) => x.trim() !== '')) {
      if (rows.length >= MAX_ROWS + 1) throw new TableReadError(`The sheet has more than ${MAX_ROWS.toLocaleString('en')} rows. Export a shorter period, or split the file.`)
      rows.push(cells)
      width = Math.max(width, cells.length)
    }
  }
  for (const row of rows) while (row.length < width) row.push('')
  return rows
}

// --------------------------------------------------------------- dispatch
export interface ReadTable { format: 'csv' | 'xlsx'; table: string[][] }

/**
 * Any file a person chose for an import, as rows of strings. What the bytes
 * are decides, not the name a file happens to have; the name only shapes the
 * message when the bytes are something we do not read.
 */
export function readTable(filename: string, bytes: Uint8Array): ReadTable {
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? ''
  if (isOle(bytes)) throw oleError(bytes)
  if (ext === 'xls' && !isZip(bytes)) throw new TableReadError('This is an old-format Excel file (.xls). Open it in Excel and save it as .xlsx or .csv, then choose it again.')
  if (ext === 'numbers') throw new TableReadError('This is an Apple Numbers file. Export it as .xlsx or .csv and choose it again.')
  if (isZip(bytes)) return { format: 'xlsx', table: readXlsx(bytes) }
  if (bytes.length > MAX_UNCOMPRESSED) throw new TableReadError('The file is larger than 30 MB.')
  if (bytes.subarray(0, 4096).includes(0)) throw new TableReadError('The file is not text and not an .xlsx workbook. Choose an .xlsx or .csv file.')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    // Excel on a Bulgarian Windows saves "CSV" in the Cyrillic code page, not UTF-8.
    text = new TextDecoder('windows-1251').decode(bytes)
  }
  const table = parseCsv(text)
  if (table.length > MAX_ROWS + 1) throw new TableReadError(`The file has more than ${MAX_ROWS.toLocaleString('en')} rows. Export a shorter period, or split the file.`)
  if (table.some((r) => r.length > MAX_COLUMNS)) throw new TableReadError(`The file has more than ${MAX_COLUMNS} columns. Remove the columns you do not need.`)
  return { format: 'csv', table }
}

// ------------------------------------------------------------------ write
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** A ZIP archive of deflated entries. Enough for an .xlsx; not a general archiver. */
export function writeZip(files: { name: string; data: Uint8Array | string }[]): Uint8Array {
  const local: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const f of files) {
    const name = new TextEncoder().encode(f.name)
    const raw = typeof f.data === 'string' ? new TextEncoder().encode(f.data) : f.data
    const packed = new Uint8Array(deflateRawSync(raw))
    const crc = crc32(raw)
    const head = new Uint8Array(30 + name.length)
    const h = new DataView(head.buffer)
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 8, true)
    h.setUint32(14, crc, true); h.setUint32(18, packed.length, true); h.setUint32(22, raw.length, true); h.setUint16(26, name.length, true)
    head.set(name, 30)
    const dir = new Uint8Array(46 + name.length)
    const d = new DataView(dir.buffer)
    d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x0800, true); d.setUint16(10, 8, true)
    d.setUint32(16, crc, true); d.setUint32(20, packed.length, true); d.setUint32(24, raw.length, true); d.setUint16(28, name.length, true)
    d.setUint32(42, offset, true)
    dir.set(name, 46)
    local.push(head, packed)
    central.push(dir)
    offset += head.length + packed.length
  }
  const size = central.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const e = new DataView(end.buffer)
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true)
  e.setUint32(12, size, true); e.setUint32(16, offset, true)
  const out = new Uint8Array(offset + size + 22)
  let p = 0
  for (const part of [...local, ...central, end]) { out.set(part, p); p += part.length }
  return out
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  // Characters XML 1.0 cannot carry at all.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
const columnName = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : columnName(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)))

/**
 * A one-sheet workbook. Text is written as inline strings, which a
 * spreadsheet never runs as a formula; a number is a number. The first row is
 * bold, as a header.
 */
export function writeXlsx(rows: (string | number | null | undefined)[][], sheetName = 'Sheet1'): Uint8Array {
  const name = esc(sheetName.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet1')
  const body = rows.map((row, r) => {
    const cells = row.map((v, c) => {
      const ref = `${columnName(c)}${r + 1}`
      const style = r === 0 ? ' s="1"' : ''
      if (v === null || v === undefined || v === '') return ''
      if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`
      return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`
    }).join('')
    return `<row r="${r + 1}">${cells}</row>`
  }).join('')
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  return writeZip([
    { name: '[Content_Types].xml', data: `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${xml}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `${xml}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>` },
    { name: 'xl/worksheets/sheet1.xml', data: `${xml}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>` },
  ])
}

/**
 * A table as CSV text that `parseCsv` reads back to exactly the same table.
 * This is transport between the preview and the confirmation, never a file
 * anyone downloads, so unlike `toCsv` it does not make formula-like cells
 * inert: that would change "-5" or "+359" into something else on the way
 * back. The separator is whichever one `parseCsv` will detect from the header.
 */
export function tableToCsv(table: string[][]): string {
  const header = table[0] ?? []
  const count = (c: string) => header.reduce((n, h) => n + h.split(c).length - 1, 0)
  const sep = count(';') > Math.max(header.length - 1, 0) + count(',') ? ';' : ','
  const cell = (s: string) => (s.includes(sep) || /[",;\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s)
  return table.map((r) => r.map(cell).join(sep)).join('\r\n') + '\r\n'
}
