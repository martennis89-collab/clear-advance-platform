'use client'

import Link from 'next/link'
import { useRef, useState, useTransition } from 'react'
import { registerAsset } from '@/app/marketing/library/actions'
import { ASSET_ACCEPT, ASSET_BUCKET, ASSET_KINDS, ASSET_MIME, MAX_ASSET_BYTES, fmtBytes, safeFileName } from '@/app/marketing/library/rules'
import { supabaseAnonKey, supabaseUrl } from '@/lib/env'
import { FORMATS } from '@/lib/marketing/types'
import { createSupabaseBrowserClient } from '@/lib/supabase/client'

/**
 * Adds a file to the creative library.
 *
 * The file goes from this browser straight into the private bucket, as the
 * signed-in member of staff - it never passes through the application server,
 * which is why this is a client component. What the browser can know about the
 * file (its hash, its dimensions, its length) is worked out here; the server
 * action then checks the stored object itself before recording anything.
 *
 * If storage refuses - a bucket that does not exist in this environment, for
 * one - the form says so and the asset can still be registered by a link.
 */

export interface UploaderProps {
  /** Where a refusal sends the person back to. */
  back: string
  clients: { id: string; code: string; name: string }[]
  briefs?: { id: string; code: string; clientId: string }[]
  /** The client is decided by the page (a brief's, or a previous version's): null is the master library. */
  clientId?: string | null
  lockClient?: boolean
  briefId?: string
  /** A new version of this asset. */
  parentId?: string
  /** Set when the file comes out of a generator; the asset is then recorded as generated. */
  provider?: string
  defaults?: { title?: string; kind?: string; format?: string; rights?: string; tags?: string }
  submitLabel?: string
}

type Phase = 'idle' | 'hashing' | 'uploading' | 'saving'
interface Facts { width: number | null; height: number | null; duration: number | null }

const INPUT = 'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--color-accent)] disabled:opacity-60'
const LABEL = 'text-xs font-medium text-[var(--color-muted)]'
const HINT = 'text-[11px] leading-4 text-[var(--color-muted)]'

const hex = (buffer: ArrayBuffer): string => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('')

/** Dimensions and length as the browser decodes them. A file it cannot decode simply has none on record. */
function measure(file: File): Promise<Facts> {
  const none: Facts = { width: null, height: null, duration: null }
  const media = ASSET_MIME[file.type]
  if (media !== 'image' && media !== 'video') return Promise.resolve(none)
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const done = (facts: Facts) => { URL.revokeObjectURL(url); resolve(facts) }
    const timer = window.setTimeout(() => done(none), 15_000)
    if (media === 'image') {
      const img = new Image()
      img.onload = () => { window.clearTimeout(timer); done({ width: img.naturalWidth || null, height: img.naturalHeight || null, duration: null }) }
      img.onerror = () => { window.clearTimeout(timer); done(none) }
      img.src = url
    } else {
      const video = document.createElement('video')
      video.preload = 'metadata'
      video.onloadedmetadata = () => {
        window.clearTimeout(timer)
        done({ width: video.videoWidth || null, height: video.videoHeight || null, duration: Number.isFinite(video.duration) ? Math.round(video.duration * 100) / 100 : null })
      }
      video.onerror = () => { window.clearTimeout(timer); done(none) }
      video.src = url
    }
  })
}

/** One request with the person's own token, so the upload can report how far it has got. */
function upload(path: string, file: File, token: string, onProgress: (share: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${supabaseUrl()}/storage/v1/object/${ASSET_BUCKET}/${path}`)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.setRequestHeader('apikey', supabaseAnonKey())
    xhr.setRequestHeader('Content-Type', file.type)
    xhr.setRequestHeader('Cache-Control', 'max-age=3600')
    xhr.setRequestHeader('x-upsert', 'false')
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve()
      let message = `Storage answered ${xhr.status}.`
      try {
        const body = JSON.parse(xhr.responseText) as { message?: string; error?: string }
        if (body.message || body.error) message = `Storage refused the file: ${body.message ?? body.error}.`
      } catch { /* not JSON; the status is all there is to say */ }
      reject(new Error(message))
    }
    xhr.onerror = () => reject(new Error('The upload did not reach storage. Check the connection and try again.'))
    xhr.onabort = () => reject(new Error('The upload was cancelled.'))
    xhr.send(file)
  })
}

export function AssetUploader(props: UploaderProps) {
  const { back, clients, briefs = [], lockClient, parentId, provider, defaults = {} } = props
  const form = useRef<HTMLFormElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [facts, setFacts] = useState<Facts>({ width: null, height: null, duration: null })
  const [clientId, setClientId] = useState(props.clientId ?? '')
  const [briefId, setBriefId] = useState(props.briefId ?? '')
  const [title, setTitle] = useState(defaults.title ?? '')
  const [kind, setKind] = useState(defaults.kind ?? 'image')
  const [link, setLink] = useState('')
  const [patient, setPatient] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [storageFailed, setStorageFailed] = useState(false)
  const [duplicate, setDuplicate] = useState<{ id: string; title: string; code: string | null } | null>(null)
  const [pending, startTransition] = useTransition()

  const client = clients.find((c) => c.id === clientId)
  const busy = phase !== 'idle' || pending
  const briefOptions = briefs.filter((b) => b.clientId === clientId)

  const choose = async (next: File | null) => {
    setError(''); setDuplicate(null); setFile(null); setFacts({ width: null, height: null, duration: null })
    if (!next) return
    const media = ASSET_MIME[next.type]
    if (!media) return setError(`“${next.name}” is ${next.type || 'of an unknown type'}. Only JPEG, PNG, WebP, GIF or AVIF images, MP4, MOV or WebM video, and PDF are accepted.`)
    if (next.size > MAX_ASSET_BYTES) return setError(`“${next.name}” is ${fmtBytes(next.size)}. The limit is 200 MB.`)
    if (next.size === 0) return setError(`“${next.name}” is empty.`)
    setFile(next)
    if (!title) setTitle(next.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 200))
    if (!defaults.kind && (kind === 'image' || kind === 'video' || kind === 'document')) setKind(media)
    setFacts(await measure(next))
  }

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || !form.current) return
    setError(''); setDuplicate(null)
    const data = new FormData(form.current)
    const useFile = file && !link.trim()
    if (!useFile && !link.trim()) return setError('Choose a file, or give a link to where the file is kept.')

    if (useFile) {
      let path = ''
      try {
        setPhase('hashing')
        const sha256 = hex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
        const supabase = createSupabaseBrowserClient()

        // The same bytes already on file for this client are shown, not uploaded a second time.
        let same = supabase.from('mkt_assets').select('id, title, code').eq('sha256', sha256).neq('status', 'archived').limit(1)
        same = clientId ? same.eq('client_id', clientId) : same.is('client_id', null)
        const { data: hit } = await same
        if (hit?.length) {
          setPhase('idle')
          return setDuplicate(hit[0] as { id: string; title: string; code: string | null })
        }

        const { data: auth } = await supabase.auth.getSession()
        const token = auth.session?.access_token
        if (!token) throw new Error('Your session has ended. Sign in again, then upload.')
        path = `${client?.code ?? 'master'}/${crypto.randomUUID()}-${safeFileName(file.name)}`
        setPhase('uploading'); setProgress(0)
        await upload(path, file, token, setProgress)

        data.set('storage_path', path)
        data.set('sha256', sha256)
        data.set('width', facts.width ? String(facts.width) : '')
        data.set('height', facts.height ? String(facts.height) : '')
        data.set('duration_s', facts.duration ? String(facts.duration) : '')
        data.delete('external_url')
      } catch (err) {
        setPhase('idle')
        // Hashing and the duplicate check fail before anything is sent; only a failure after that is storage's.
        if (path) setStorageFailed(true)
        return setError(err instanceof Error ? err.message : 'The file could not be uploaded.')
      }
    }
    setPhase('saving')
    startTransition(async () => {
      // Redirects on success and on refusal alike; the page it lands on says which.
      try {
        await registerAsset(data)
      } catch (err) {
        if (typeof (err as { digest?: unknown })?.digest === 'string' && (err as { digest: string }).digest.startsWith('NEXT_REDIRECT')) throw err
        setError('The file was uploaded but the asset could not be recorded. Try again.')
      }
      setPhase('idle')
    })
  }

  return (
    <form ref={form} onSubmit={submit} className="flex flex-col gap-4" aria-busy={busy}>
      <input type="hidden" name="back" value={back} />
      {parentId ? <input type="hidden" name="parent_id" value={parentId} /> : null}
      {provider ? <input type="hidden" name="provider" value={provider} /> : null}
      {lockClient ? <input type="hidden" name="client_id" value={clientId} /> : null}
      {props.briefId ? <input type="hidden" name="brief_id" value={props.briefId} /> : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL}>File</span>
          {/* No name: the file itself is never posted to the application, only to storage. */}
          <input type="file" accept={ASSET_ACCEPT} disabled={busy} onChange={(e) => void choose(e.target.files?.[0] ?? null)} className={`${INPUT} file:mr-3 file:rounded file:border file:border-[var(--color-line)] file:bg-[var(--color-page)] file:px-2 file:py-1 file:text-xs`} />
          <span className={HINT}>
            Images (JPEG, PNG, WebP, GIF, AVIF), video (MP4, MOV, WebM) or PDF, up to 200 MB. Stored privately; opened only through time-limited links.
            {file ? ` Selected: ${file.name}, ${fmtBytes(file.size)}${facts.width && facts.height ? `, ${facts.width}×${facts.height}` : ''}${facts.duration ? `, ${facts.duration}s` : ''}.` : ''}
          </span>
        </label>

        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL}>Or a link to the file, instead of uploading it</span>
          <input name="external_url" type="url" inputMode="url" value={link} onChange={(e) => setLink(e.target.value)} disabled={busy} placeholder="https://" className={INPUT} />
          <span className={HINT}>Recorded as an external link: the file itself is not held here, so it has no preview, hash or dimensions. If both are given, the link is used.</span>
        </label>

        <label className="flex flex-col gap-1">
          <span className={LABEL}>Title</span>
          <input name="title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} className={INPUT} />
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Kind</span>
          <select name="kind" value={kind} onChange={(e) => { setKind(e.target.value); if (e.target.value === 'patient') setPatient(true) }} disabled={busy} className={INPUT}>
            {Object.entries(ASSET_KINDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>

        {lockClient ? (
          <div className="flex flex-col gap-1">
            <span className={LABEL}>Client</span>
            <p className="py-1.5 text-sm">{client ? `${client.name} (${client.code})` : 'Master library (no client)'}</p>
          </div>
        ) : (
          <label className="flex flex-col gap-1">
            <span className={LABEL}>Client</span>
            <select name="client_id" value={clientId} onChange={(e) => { setClientId(e.target.value); setBriefId('') }} disabled={busy} className={INPUT}>
              <option value="">Master library (no client)</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
            </select>
          </label>
        )}
        {props.briefId || parentId ? null : (
          <label className="flex flex-col gap-1">
            <span className={LABEL}>Brief it was produced from (optional)</span>
            <select name="brief_id" value={briefId} onChange={(e) => setBriefId(e.target.value)} disabled={busy || !briefOptions.length} className={INPUT}>
              <option value="">{briefOptions.length ? 'No brief' : clientId ? 'This client has no briefs' : 'Choose a client to see its briefs'}</option>
              {briefOptions.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
            </select>
            <span className={HINT}>Linked to a brief, the asset takes its concept, angle, hook, format and name from it.</span>
          </label>
        )}
        {props.briefId || briefId || parentId ? null : (
          <label className="flex flex-col gap-1">
            <span className={LABEL}>Format (optional)</span>
            <select name="format" defaultValue={defaults.format ?? ''} disabled={busy} className={INPUT}>
              <option value="">Not a creative format</option>
              {Object.entries(FORMATS).map(([key, f]) => <option key={key} value={key}>{f.label}</option>)}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Tags</span>
          <input name="tags" defaultValue={defaults.tags ?? ''} disabled={busy} placeholder="comma separated" className={INPUT} />
        </label>
      </div>

      <fieldset className="grid grid-cols-1 gap-3 rounded border border-[var(--color-line)] p-3 sm:grid-cols-2">
        <legend className="px-1 text-xs font-medium text-[var(--color-muted)]">Rights and people</legend>
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={LABEL}>Usage rights</span>
          <textarea name="rights" rows={2} defaultValue={defaults.rights ?? ''} disabled={busy} placeholder="Who owns it, the licence, where and until when it may be used" className={`${INPUT} min-h-14 leading-5`} />
        </label>
        <label className="flex items-start gap-2 text-sm sm:col-span-2">
          <input type="checkbox" name="rights_confirmed" disabled={busy} className="mt-0.5" />
          <span>I confirm we hold the usage rights. <span className="text-[var(--color-muted)]">An asset cannot be approved without this.</span></span>
        </label>
        <label className="flex items-start gap-2 text-sm sm:col-span-2">
          <input type="checkbox" name="contains_patient" checked={patient} onChange={(e) => setPatient(e.target.checked)} disabled={busy || kind === 'patient'} className="mt-0.5" />
          <span>Contains an identifiable patient.</span>
        </label>
        {kind === 'patient' ? <input type="hidden" name="contains_patient" value="on" /> : null}
        {patient || kind === 'patient' ? (
          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className={LABEL}>Consent reference</span>
            <input name="patient_consent_ref" maxLength={200} disabled={busy} placeholder="Where the signed consent is filed (a reference, not the document)" className={INPUT} />
            <span className={HINT}>A reference to the consent the clinic holds. Never a patient&apos;s name or contact details. Approval is refused without it.</span>
          </label>
        ) : null}
      </fieldset>

      {provider ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className={LABEL}>Model used in {provider}</span>
            <input name="model" maxLength={120} disabled={busy} className={INPUT} />
          </label>
          <label className="flex flex-col gap-1">
            <span className={LABEL}>{provider} job or generation id</span>
            <input name="external_job_id" maxLength={200} disabled={busy} className={INPUT} />
          </label>
        </div>
      ) : (
        <details className="rounded border border-[var(--color-line)] px-3 py-2">
          <summary className="cursor-pointer text-xs text-[var(--color-muted)]">Made with a generator? Record which</summary>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1"><span className={LABEL}>Provider</span><input name="provider" maxLength={80} disabled={busy} placeholder="e.g. higgsfield" className={INPUT} /></label>
            <label className="flex flex-col gap-1"><span className={LABEL}>Model</span><input name="model" maxLength={120} disabled={busy} className={INPUT} /></label>
            <label className="flex flex-col gap-1"><span className={LABEL}>External job id</span><input name="external_job_id" maxLength={200} disabled={busy} className={INPUT} /></label>
          </div>
          <p className={`mt-2 ${HINT}`}>With a provider, an uploaded file is recorded as generated rather than as a plain upload.</p>
        </details>
      )}

      {phase !== 'idle' ? (
        <div role="status" className="flex flex-col gap-1 text-sm">
          <span>
            {phase === 'hashing' ? 'Reading the file and checking it is not already on file…' : phase === 'uploading' ? `Uploading… ${Math.round(progress * 100)}%` : 'Recording the asset…'}
          </span>
          {phase === 'uploading' ? <progress value={progress} max={1} className="h-1.5 w-full" aria-label="Upload progress" /> : null}
        </div>
      ) : null}

      {duplicate ? (
        <p role="alert" className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          The same file is already on file{client ? ` for ${client.name}` : ' in the master library'}:{' '}
          <Link href={`/marketing/library/${duplicate.id}`} className="underline underline-offset-4">{duplicate.code ?? duplicate.title}</Link>. Nothing was uploaded.
          If this is meant to be a new version, change the file; if it is meant for another client, choose that client.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
          {error}
          {storageFailed ? ' Nothing was recorded. If storage is not available in this environment, put the file where the team keeps files and register it with the link field above instead.' : ''}
        </p>
      ) : null}

      <div>
        <button type="submit" disabled={busy} className="inline-flex items-center justify-center rounded border border-[var(--color-accent)] bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50">
          {props.submitLabel ?? (parentId ? 'Add this version' : 'Add to the library')}
        </button>
      </div>
    </form>
  )
}
