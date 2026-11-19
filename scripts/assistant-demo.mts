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
 * Everything is gone when the process stops. This file is a development tool;
 * it is not deployed and nothing in the app imports it.
 */
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import { providerFromEnv } from '../lib/assistant/engine.ts'
import {
  handleConfig,
  handleLead,
  handleMessage,
  handleOptions,
  handleSession,
  openPreviewSession,
} from '../lib/assistant/http.ts'
import { publicConfig, type AssistantRow } from '../lib/assistant/config.ts'
import { createHarness } from '../tests/assistant-harness.mts'

const PORT = Number(process.env.PORT ?? 3190)
const ORIGIN = `http://localhost:${PORT}`

if (process.env.NODE_ENV === 'production') {
  console.error('The demo is a development tool and does not run in production.')
  process.exit(1)
}

const harness = await createHarness() // shared clinical layer approved by a synthetic reviewer; clinic entries stay drafts
await harness.db.query(`update public.assistants set allowed_origins = $1 where organization_id = $2`, [[ORIGIN], harness.a])
await harness.db.query(`update public.organizations set name = 'Демо Дентал (измислена клиника)' where id = $1`, [harness.a])
await harness.db.query(
  `update public.assistants set config = config || '{"clinic_name":"Демо Дентал"}'::jsonb where organization_id = $1`,
  [harness.a],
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
  return { leads: leads.rows, conversion_events: events.rows, recent_sessions: sessions.rows }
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
    if (url.pathname === '/') return html(page(false))
    if (url.pathname === '/preview') return html(page(true))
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
        return send(Response.json({ ok: true, config: publicConfig(rows[0], 'Демо Дентал') }))
      }
      return send(await openPreviewSession(harness.admin, { organizationId: harness.a, service: 'invisalign' }))
    }

    const request = await toRequest(req)
    if (req.method === 'OPTIONS') return send(handleOptions(request))
    if (url.pathname === '/api/v1/assistant/config') return send(await handleConfig(request, deps))
    if (url.pathname === '/api/v1/assistant/session') return send(await handleSession(request, deps))
    if (url.pathname === '/api/v1/assistant/message') return send(await handleMessage(request, deps))
    if (url.pathname === '/api/v1/assistant/lead') {
      const response = await handleLead(request, deps)
      // Stands in for Next's after(): run what was scheduled for after the response.
      while (harness.deferred.length) await harness.deferred.shift()!().catch(() => undefined)
      return send(response)
    }
    res.writeHead(404).end('not found')
  } catch (err) {
    console.error(err)
    res.writeHead(500).end('error')
  }
})

server.listen(PORT, () => {
  console.log(`\nAssistant demo: ${ORIGIN}   (operator view: ${ORIGIN}/preview)`)
  console.log(`Model: ${provider?.name === 'openai' ? 'OpenAI - what you type is sent to OpenAI. Invented people only.' : 'offline stand-in (no network, no cost)'}`)
  console.log('Synthetic clinic, in-memory database. Ctrl+C discards everything.\n')
})
