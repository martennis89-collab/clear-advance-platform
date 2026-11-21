/**
 * The assistant on your laptop, with nothing else running.
 *
 *   npm run assistant:demo            # http://localhost:3190
 *
 * No Docker, no Supabase project, no API key, no network. It starts an
 * in-memory Postgres with the real migrations, seeds a SYNTHETIC clinic from
 * the real knowledge pack, and serves the real widget against the real
 * handlers. The only stand-in is the model: answers come from the offline
 * provider (keyword matching over the knowledge), unless you deliberately set
 * OPENAI_API_KEY and ASSISTANT_OPENAI_MODEL - in which case what you type is
 * sent to OpenAI, so type invented people only.
 *
 *   /           a visitor's view: approved knowledge only
 *   /preview    an operator's view: drafts too, leads stored as test data
 *   /demo/crm   what landed in the lead tables (JSON)
 *
 * To try it on a real landing page, point it at the page's folder:
 *
 *   npm run assistant:demo -- --page "C:\path\to\landing-page"
 *
 * The folder's index.html is served as it is, with the widget's script tag
 * added in the response only - no file in the folder is read for anything but
 * serving, and none is ever written. With --page:
 *
 *   /           your page, operator preview (drafts readable, test leads)
 *   /visitor    your page, as a visitor would get it (approved knowledge only)
 *
 * Everything is gone when the process stops. This file is a development tool;
 * it is not deployed and nothing in the app imports it.
 */
import { readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { providerFromEnv } from '../lib/assistant/engine.ts'
import {
  handleConfig,
  handleLead,
  handleEvent,
  handleMessage,
  handleOptions,
  handleSession,
  openPreviewSession,
} from '../lib/assistant/http.ts'
import { publicConfig, type AssistantRow } from '../lib/assistant/config.ts'
import { createHarness } from '../tests/assistant-harness.mts'
import { loadEnv } from './env.mjs'

// So a key and model placed in .env.local are picked up the same way `next dev` would.
loadEnv()

const PORT = Number(process.env.PORT ?? 3190)
const ORIGIN = `http://localhost:${PORT}`

if (process.env.NODE_ENV === 'production') {
  console.error('The demo is a development tool and does not run in production.')
  process.exit(1)
}

// --page <folder>: serve a real landing page with the assistant added to it.
const pageFlag = process.argv.indexOf('--page')
const pageDir = pageFlag !== -1 && process.argv[pageFlag + 1] ? resolve(process.argv[pageFlag + 1]) : null
if (pageDir) {
  const index = await stat(resolve(pageDir, 'index.html')).catch(() => null)
  if (!index?.isFile()) {
    console.error(`No index.html in "${pageDir}". Pass the folder that contains the landing page's index.html.`)
    process.exit(1)
  }
}
// --bottom-mobile <px>: lift the chat button above something the page fixes to its bottom edge.
const liftFlag = process.argv.indexOf('--bottom-mobile')
const lift = liftFlag !== -1 && /^\d{1,3}$/.test(process.argv[liftFlag + 1] ?? '') ? process.argv[liftFlag + 1] : null
// On its own page the assistant keeps the pack's own clinic name; the stub page uses an invented one.
const CLINIC = pageDir ? 'SNAP Dental Care' : 'Демо Дентал'

const harness = await createHarness() // shared clinical layer approved by a synthetic reviewer; clinic entries stay drafts
await harness.db.query(`update public.assistants set allowed_origins = $1 where organization_id = $2`, [[ORIGIN], harness.a])
await harness.db.query(`update public.organizations set name = $2 where id = $1`, [harness.a, `${CLINIC} (локален тест)`])
await harness.db.query(
  `update public.assistants set config = config || $2::jsonb where organization_id = $1`,
  [harness.a, JSON.stringify({ clinic_name: CLINIC })],
)
const provider = providerFromEnv()
const deps = { ...harness.deps, provider }

const page = (preview: boolean) => `<!doctype html>
<html lang="bg"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Демо · чат асистент</title>
<style>
 body{margin:0;font-family:Inter,system-ui,sans-serif;background:#fbf9f5;color:#1b1a18;line-height:1.5}
 main{max-width:760px;margin:0 auto;padding:40px 20px 120px}
 h1{font-family:Georgia,serif;font-weight:500;font-size:34px;margin:0 0 8px}
 .ribbon{background:#7a1f1f;color:#fff;text-align:center;padding:6px;font-size:12px;font-weight:600}
 .box{border:1px solid #ddd6c9;border-radius:12px;padding:16px;margin-top:20px;background:#fff}
 pre{white-space:pre-wrap;font-size:12px;margin:8px 0 0;max-height:320px;overflow:auto}
 label{font-size:14px} a{color:inherit}
</style></head><body>
<div class="ribbon">ДЕМО · измислена клиника · измислени данни · нищо не се изпраща навън${provider?.name === 'openai' ? ' ОСВЕН КЪМ OPENAI' : ''}</div>
<main>
 <h1>Invisalign в Демо Дентал</h1>
 <p>${preview ? 'Изглед на оператор (preview): асистентът чете и черновите.' : 'Изглед на посетител: само одобрено съдържание.'}
 <a href="${preview ? '/' : '/preview'}">${preview ? 'Към изгледа на посетител' : 'Към изгледа на оператор'}</a></p>
 <p>Отворете страницата с <a href="?utm_source=facebook&utm_medium=paid_social&utm_campaign=Demo+Invisalign+Adults&campaign_id=1202&ad_id=77&fbclid=IwAR-demo">примерни UTM параметри</a>, за да видите как се пази източникът.</p>
 <div class="box"><label><input type="checkbox" id="consent"> Посетителят е приел рекламните бисквитки (маркетинг съгласие)</label></div>
 <div class="box"><strong>Събития от уиджета</strong> <small>(това получава страницата; без лични данни)</small><pre id="events"></pre></div>
 <div class="box"><strong>Какво влезе в системата за запитвания</strong> <small>(таблица leads + събития за Meta)</small><pre id="crm">…</pre></div>
</main>
<script>
 window.ClearAdvanceAssistant = {
   getMarketingConsent: function(){ return document.getElementById('consent').checked },
   onEvent: function(name, detail){ var e=document.getElementById('events'); e.textContent += name + ' ' + JSON.stringify(detail) + '\\n' }
 };
 function crm(){ fetch('/demo/crm').then(function(r){return r.json()}).then(function(d){ document.getElementById('crm').textContent = JSON.stringify(d,null,2) }) }
 crm(); setInterval(crm, 2500);
</script>
<script src="/assistant/widget.js" ${preview ? 'data-preview-endpoint="/demo/preview"' : `data-assistant="${harness.publicIdA}"`} defer></script>
</body></html>`

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
}

/** The landing page's own index.html, with one script tag added on the way out. */
async function landingPage(preview: boolean): Promise<string> {
  const html = await readFile(resolve(pageDir!, 'index.html'), 'utf8')
  const tag =
    `<script src="/assistant/widget.js" ${preview ? 'data-preview-endpoint="/demo/preview"' : `data-assistant="${harness.publicIdA}"`}${lift ? ` data-bottom-mobile="${lift}"` : ''} defer></script>`
  return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${tag}\n</body>`) : html + tag
}

/** A file from the landing page folder, and only from inside it. */
async function landingFile(pathname: string): Promise<{ body: Buffer; type: string } | null> {
  let relative: string
  try {
    relative = decodeURIComponent(pathname).replace(/^\/+/, '')
  } catch {
    return null
  }
  const file = resolve(pageDir!, relative)
  if (file !== pageDir && !file.startsWith(pageDir! + sep)) return null
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) return null
  return { body: await readFile(file), type: MIME[extname(file).toLowerCase()] ?? 'application/octet-stream' }
}

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value)
  // Same-origin GETs carry no Origin header; the demo page IS the allowed page.
  if (!headers.has('origin')) headers.set('origin', ORIGIN)
  headers.set('x-forwarded-for', req.socket.remoteAddress ?? 'local')
  const method = req.method ?? 'GET'
  return new Request(`${ORIGIN}${req.url}`, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? undefined : Buffer.concat(chunks),
  })
}

async function crm() {
  const leads = await harness.db.query(
    `select created_at, name, phone_e164, email, source, status, is_test, consent_marketing,
            utm_source, utm_campaign, campaign_id, ad_id, fbclid, landing_page, event_id, qualification
       from public.leads order by created_at desc`,
  )
  const events = await harness.db.query(`select event_name, event_id from public.tracking_events order by created_at desc`)
  const sessions = await harness.db.query(
    `select mode, message_count, tokens_in, tokens_out, signals, knowledge_gaps, (lead_id is not null) as became_lead
       from public.assistant_sessions order by created_at desc limit 5`,
  )
  // The conversation record, newest session first: what was asked, what was
  // answered, what the visitor did. The /admin page shows the same rows.
  const transcript = await harness.db.query(
    `select e.session_id, e.created_at, e.kind, e.name, e.body, e.meta
       from public.assistant_events e
       join public.assistant_sessions s on s.id = e.session_id
      order by s.created_at desc, e.id
      limit 200`,
  )
  return {
    leads: leads.rows,
    conversion_events: events.rows,
    recent_sessions: sessions.rows,
    conversations: transcript.rows,
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', ORIGIN)
    const send = async (response: Response) => {
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    }
    const html = (body: string) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(body)
    }

    if (url.pathname === '/favicon.ico') return void res.writeHead(204).end()
    if (pageDir) {
      if (url.pathname === '/' || url.pathname === '/index.html') return html(await landingPage(true))
      if (url.pathname === '/visitor') return html(await landingPage(false))
    } else {
      if (url.pathname === '/') return html(page(false))
      if (url.pathname === '/preview') return html(page(true))
    }
    if (url.pathname === '/assistant/widget.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
      return res.end(await readFile('public/assistant/widget.js'))
    }
    if (url.pathname === '/demo/crm') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      return res.end(JSON.stringify(await crm()))
    }
    if (url.pathname === '/demo/preview') {
      // Stands in for the /admin preview route, which checks the signed-in
      // operator. Here the "operator" is whoever started this process.
      if (req.method === 'GET') {
        const { rows } = await harness.db.query<AssistantRow>(`select * from public.assistants where organization_id = $1`, [harness.a])
        return send(Response.json({ ok: true, config: publicConfig(rows[0], CLINIC) }))
      }
      return send(await openPreviewSession(harness.admin, { organizationId: harness.a, service: 'invisalign' }))
    }

    const request = await toRequest(req)
    if (req.method === 'OPTIONS') return send(handleOptions(request))
    if (url.pathname === '/api/v1/assistant/config') return send(await handleConfig(request, deps))
    if (url.pathname === '/api/v1/assistant/session') return send(await handleSession(request, deps))
    if (url.pathname === '/api/v1/assistant/message') return send(await handleMessage(request, deps))
    if (url.pathname === '/api/v1/assistant/event') return send(await handleEvent(request, deps))
    if (url.pathname === '/api/v1/assistant/lead') {
      const response = await handleLead(request, deps)
      // Stands in for Next's after(): run what was scheduled for after the response.
      while (harness.deferred.length) await harness.deferred.shift()!().catch(() => undefined)
      return send(response)
    }
    if (pageDir && (req.method === 'GET' || req.method === 'HEAD')) {
      const file = await landingFile(url.pathname)
      if (file) {
        res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' })
        return res.end(file.body)
      }
    }
    res.writeHead(404).end('not found')
  } catch (err) {
    console.error(err)
    res.writeHead(500).end('error')
  }
})

server.listen(PORT, () => {
  if (pageDir) {
    console.log(`\nYour landing page with the assistant: ${ORIGIN}`)
    console.log(`  drafts readable (operator preview):   ${ORIGIN}/`)
    console.log(`  approved knowledge only (visitor):    ${ORIGIN}/visitor`)
    console.log(`  what reached the lead tables:         ${ORIGIN}/demo/crm`)
    console.log(`Serving, read-only: ${pageDir}`)
  } else {
    console.log(`\nAssistant demo: ${ORIGIN}   (operator view: ${ORIGIN}/preview)`)
  }
  console.log(`Model: ${provider?.name === 'openai' ? 'OpenAI - what you type is sent to OpenAI. Invented people only.' : 'offline stand-in (no network, no cost)'}`)
  console.log('Synthetic clinic, in-memory database. Ctrl+C discards everything.\n')
})
