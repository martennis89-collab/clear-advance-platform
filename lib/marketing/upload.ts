import { parseCsv } from './csv'
import { MarketingError } from './service'
import { TableReadError, readTable, tableToCsv } from './xlsx'

/**
 * The file a person chose for an import, read once on the server.
 *
 * The preview step receives the file; the confirmation step receives the
 * table the preview read, carried back by the browser as CSV text in a hidden
 * field. A workbook is therefore unpacked once, and both steps plan from the
 * same rows whichever kind of file it was.
 */

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024

export interface UploadedTable { table: string[][]; csv: string; filename: string; format: 'csv' | 'xlsx' }

export async function tableFromForm(form: FormData, o: { fallbackName: string; maxBytes?: number } ): Promise<UploadedTable> {
  const max = o.maxBytes ?? MAX_UPLOAD_BYTES
  const file = form.get('file')
  if (file instanceof File && file.size > 0) {
    if (file.size > max) throw new MarketingError(`That file is larger than ${Math.round(max / 1024 / 1024)} MB. Export a shorter period, or fewer columns.`)
    let read: ReturnType<typeof readTable>
    try {
      read = readTable(file.name, new Uint8Array(await file.arrayBuffer()))
    } catch (err) {
      if (err instanceof TableReadError) throw new MarketingError(err.message)
      throw err
    }
    const csv = tableToCsv(read.table)
    // The table rides back to the confirmation inside the request; a workbook can unpack to far more than it weighs.
    if (csv.length > max) throw new MarketingError(`That sheet is larger than ${Math.round(max / 1024 / 1024)} MB once unpacked. Export a shorter period, or fewer columns.`)
    return { table: read.table, csv, filename: file.name.slice(0, 200), format: read.format }
  }
  const csv = String(form.get('csv') ?? '')
  if (!csv.trim()) throw new MarketingError('Choose a CSV or XLSX file to read.')
  if (csv.length > max) throw new MarketingError('The preview has expired or is too large. Choose the file again.')
  const name = String(form.get('filename') ?? '').trim().slice(0, 200) || o.fallbackName
  return { table: parseCsv(csv), csv, filename: name, format: /\.xlsx$/i.test(name) ? 'xlsx' : 'csv' }
}
