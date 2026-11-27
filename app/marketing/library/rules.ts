/**
 * What the creative library accepts, in one place, because the browser checks
 * it before uploading and the server checks it again before recording: the
 * first is a courtesy, the second is the rule.
 */

export const ASSET_BUCKET = 'marketing-assets'
export const MAX_ASSET_BYTES = 200 * 1024 * 1024

// SVG is left out on purpose: it is a document that can carry script, and these files are opened through signed links.
export const ASSET_MIME: Record<string, 'image' | 'video' | 'document'> = {
  'image/jpeg': 'image', 'image/png': 'image', 'image/webp': 'image', 'image/gif': 'image', 'image/avif': 'image',
  'video/mp4': 'video', 'video/quicktime': 'video', 'video/webm': 'video',
  'application/pdf': 'document',
}
export const ASSET_ACCEPT = Object.keys(ASSET_MIME).join(',')

export const ASSET_KINDS: Record<string, string> = {
  image: 'Image creative', video: 'Video creative', logo: 'Logo', brand: 'Brand material', clinician: 'Clinician photo or video',
  clinic: 'Clinic photo or video', equipment: 'Equipment', patient: 'Patient imagery', document: 'Document', reference: 'Reference', export: 'Export',
}
export const ASSET_STATUSES = ['draft', 'in_review', 'revision_requested', 'approved', 'ready', 'archived'] as const
export const ASSET_SOURCES: Record<string, string> = { upload: 'Upload', generated: 'Generated', import: 'Import', external_link: 'External link' }

export const mediaOf = (mime: string | null | undefined): 'image' | 'video' | 'document' | null => (mime ? ASSET_MIME[mime] ?? null : null)

/** A file name that is safe as one path segment: ASCII, no separators, never empty. */
export function safeFileName(name: string): string {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) : ''
  const stem = (dot > 0 ? name.slice(0, dot) : name).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'file'
  return ext ? `${stem}.${ext}` : stem
}

/** `<client code or 'master'>/<uuid>-<file name>`: the only shape of path the library records. */
export const ASSET_PATH = /^([A-Z0-9]{2,8}|master)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[A-Za-z0-9.-]+)$/

export const fmtBytes = (bytes: number | null | undefined): string => {
  if (bytes === null || bytes === undefined) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

export const cleanTags = (raw: string[]): string[] =>
  [...new Set(raw.map((t) => t.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40)).filter(Boolean))].slice(0, 20)
