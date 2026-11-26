import Link from 'next/link'
import { BUTTON, BUTTON_PRIMARY, CODE, Caveat, Empty, Fact, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, TABLE, TABLE_WRAP, TD, TH, Tag, fmtWhen, type Tone } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { adStatusBasis } from '@/lib/marketing/integrations/meta-sync'
import { INTEGRATIONS, credentialState, type IntegrationEntry } from '@/lib/marketing/integrations/registry'
import {
  CONNECTION_LABELS, FIXTURE_SCENARIOS, FIXTURE_SCENARIO_LABELS, VERIFICATION_LABELS, fixtureMode,
  type ConnectionStatus, type StatusReport, type SyncRun, type Verification,
} from '@/lib/marketing/integrations/types'
import { hrefFor } from '@/lib/marketing/links'
import { list } from '@/lib/marketing/service'
import type { Client, Treatment } from '@/lib/marketing/types'
import { importFromAdLibrary, saveClientIntegration, syncNow, testAdLibrary, testMetaConnection } from './actions'

export const dynamic = 'force-dynamic'
// "Sync now" for ninety days is several requests to Meta inside one server action.
export const maxDuration = 300

/**
 * The Integration Centre: what the Marketing OS can reach, what it cannot, and
 * how anyone would know.
 *
 * Every status on this page is derived, on the server, from two things: which
 * environment variables are set (a yes or a no, never a value) and the runs
 * recorded in mkt_sync_runs (or, for Higgsfield, mkt_generation_jobs).
 * "Connected" appears only when the most recent LIVE call succeeded. A run
 * against a fixture is listed, tagged "FIXTURE - not live", and counts for
 * nothing.
 */

const STATUS_TONE: Record<ConnectionStatus, Tone> = { not_configured: 'quiet', configured_unverified: 'wait', connected: 'good', error: 'stop' }
const VERIFY_TONE: Record<Verification, Tone> = { verified_docs: 'good', fixtures_only: 'info', awaiting_credentials: 'wait', awaiting_permission: 'wait', unsupported: 'quiet' }
const H3 = 'mb-1.5 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]'

type ClientRow = Client & { meta_sync_enabled?: boolean | null }
type AdCheck = { id: string; name: string; client_id: string; campaign_id: string; publication_status: string; status_source: string; status_confirmed_at: string | null; external_status: string | null; external_status_at: string | null }

function ModeTag({ mode }: { mode: SyncRun['mode'] }) {
  return mode === 'fixture' ? <Tag tone="stop">FIXTURE - not live</Tag> : <Tag tone="quiet">Live</Tag>
}

function RunStatus({ run }: { run: SyncRun }) {
  return <Tag tone={run.status === 'ok' ? 'good' : run.status === 'failed' ? 'stop' : 'wait'}>{run.status === 'ok' ? 'Succeeded' : run.status === 'failed' ? 'Failed' : 'Running'}</Tag>
}

const statNumber = (run: SyncRun | undefined, key: string): number | null => {
  const value = run?.stats?.[key]
  return typeof value === 'number' ? value : null
}

function summarise(run: SyncRun): string {
  const s = run.stats ?? {}
  const n = (key: string) => (typeof s[key] === 'number' ? (s[key] as number) : null)
  if ((run.kind === 'sync' || run.kind === 'history') && n('ads_seen') !== null) return `${n('campaigns_seen')} campaigns, ${n('adsets_seen') ?? 0} ad sets, ${n('ads_seen')} ads, ${n('figures_written')} daily figures`
  if (run.kind === 'import' && n('found') !== null) return `${n('found')} found, ${n('added')} added, ${n('duplicates')} already on file`
  if (run.kind === 'verify' && n('returned') !== null) return `${n('returned')} returned`
  if (run.kind === 'verify' && Array.isArray(s.permissions_granted)) return `permissions: ${(s.permissions_granted as string[]).join(', ') || 'none'}`
  return ''
}

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { db, can } = await requireMarketing()
  const q = await searchParams
  const admin = can('admin')
  // Read on the server and reduced to booleans before anything is rendered. No value leaves this function.
  const env = process.env
  const fixtures = fixtureMode(env)

  const [runs, clients, treatments, checks] = await Promise.all([
    list<SyncRun>(db.from('mkt_sync_runs').select('*').order('started_at', { ascending: false }).limit(300), 'sync runs'),
    list<ClientRow>(db.from('mkt_clients').select('*').order('name'), 'clients'),
    list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false).order('sort'), 'treatments'),
    // Ads where a person's confirmation and Meta's report both exist: the page says which one the status rests on.
    list<AdCheck>(db.from('mkt_ads').select('id, name, client_id, campaign_id, publication_status, status_source, status_confirmed_at, external_status, external_status_at').not('status_confirmed_at', 'is', null).not('external_status', 'is', null).order('external_status_at', { ascending: false }).limit(50), 'ads'),
  ])
  const clientName = new Map(clients.map((c) => [c.id, c.name]))
  const active = clients.filter((c) => c.status !== 'archived')
  const syncing = active.filter((c) => c.meta_ad_account)

  const states = await Promise.all(INTEGRATIONS.map(async (entry) => {
    const mine = entry.runProvider ? runs.filter((r) => r.provider === entry.runProvider) : []
    const lastLive = mine.find((r) => r.mode === 'live' && r.status !== 'running') ?? null
    let report: StatusReport
    try {
      report = entry.probe ? await entry.probe(db) : entry.status(env, lastLive)
    } catch {
      report = { status: 'error', detail: 'The status could not be worked out.' }
    }
    return { entry, mine, report }
  }))

  return (
    <>
      <PageHeader
        title="Integrations"
        crumbs={[['Marketing OS', '/marketing']]}
        lead="What the Marketing OS is connected to, what each connection can and cannot do, and the record of every call."
      />
      <Notice error={q.error} ok={q.ok} />

      <Panel title="Where credentials live">
        <div className="flex flex-col gap-2 text-sm">
          <p>
            Every token and API key is an environment variable of the deployment (Vercel &gt; Project &gt; Settings &gt; Environment Variables), read on the server only. None is stored in the database, written to a log, sent to a browser or shown here: this page shows only whether each is set. That is the more secure choice for this application, and the owner agreed to keep it. Changing a credential is a redeploy, not a form.
          </p>
          <p className="text-[var(--color-muted)]">
            What can be edited here is per-client configuration that is not secret: ad account id, page id, Higgsfield project link and the sync switch, under <a href="#clients" className={LINK}>Client configuration</a>. The full checklist of variables, with where to get each one, is in <code className={CODE}>docs/marketing/INTEGRATIONS.md</code>.
          </p>
          {fixtures.on ? (
            <p role="status" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-red-900">
              <strong>FIXTURE MODE IS ON.</strong> &quot;Test connection&quot; and &quot;Sync now&quot; can run against invented data. Those runs are tagged FIXTURE - not live, never count as connected, and everything they write is named &quot;[FIXTURE] ...&quot;. This must never be on in production.
            </p>
          ) : (
            <p className="text-xs text-[var(--color-muted)]">Fixture runs are unavailable here. {fixtures.reason}</p>
          )}
        </div>
      </Panel>

      <Panel title="At a glance">
        <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
          {states.map(({ entry, report }) => (
            <li key={entry.id} className="flex items-center justify-between gap-3">
              <a href={`#${entry.id}`} className={LINK}>{entry.name}</a>
              <Tag tone={STATUS_TONE[report.status]}>{CONNECTION_LABELS[report.status]}</Tag>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-[var(--color-muted)]">
          The Marketing OS reads from Meta. It does not create campaigns or ads, change budgets, publish or pause anything, and it sends nothing about patients to any ad platform. Those are not switched off; they are not built.
        </p>
      </Panel>

      <Panel title="Manual fallbacks" note="Everything below works with no credentials at all." id="manual">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li><Link href="/marketing/campaigns/import" className={LINK}>Import a performance CSV</Link> exported from Ads Manager: spend, impressions and clicks per ad per day. Importing the same file twice replaces the same days.</li>
          <li><Link href="/marketing/campaigns" className={LINK}>Link ads by hand</Link> on a campaign&apos;s page: add an ad, give it its Meta ad id and choose its concept.</li>
          <li><Link href="/marketing/research" className={LINK}>Add competitor research by hand</Link>: paste the copy and the link to the advertisement.</li>
          <li><Link href="/marketing/studio" className={LINK}>Copy a production prompt</Link> from a brief, generate in Higgsfield, then upload the result on the brief page or in the <Link href="/marketing/library" className={LINK}>Creative library</Link> with provider &quot;higgsfield&quot; and the job id.</li>
          <li><Link href="/marketing/import" className={LINK}>Import existing creatives&apos; metadata</Link> (for example, a list of Higgsfield generations) in bulk.</li>
          <li><Link href="/marketing/strategist" className={LINK}>Ask the strategist</Link>: without an AI key it answers from records only.</li>
        </ul>
      </Panel>

      <ClientConfiguration admin={admin} clients={active} runs={runs} />

      {states.map(({ entry, mine, report }) => (
        <IntegrationPanel key={entry.id} entry={entry} runs={mine} report={report} env={env} clientName={clientName}>
          {entry.id === 'meta' ? <MetaActions admin={admin} ready={entry.capabilities(env).some((c) => c.key === 'verify' && c.available)} fixtures={fixtures.on} syncing={syncing} runs={mine} checks={checks} clientName={clientName} /> : null}
          {entry.id === 'meta_ad_library' ? <LibraryActions admin={admin} ready={entry.capabilities(env).some((c) => c.key === 'search' && c.available)} treatments={treatments} /> : null}
          {entry.id === 'higgsfield' ? <HiggsfieldNote ready={entry.capabilities(env).some((c) => c.key === 'submit_image' && c.available)} /> : null}
        </IntegrationPanel>
      ))}
    </>
  )
}

function IntegrationPanel({ entry, runs, report, env, clientName, children }: {
  entry: IntegrationEntry; runs: SyncRun[]; report: StatusReport; env: Record<string, string | undefined>; clientName: Map<string, string>; children?: React.ReactNode
}) {
  const credentials = credentialState(entry, env)
  const missing = credentials.required.filter((c) => !c.set)
  const capabilities = entry.capabilities(env)
  const live = runs.filter((r) => r.mode === 'live')
  const lastOk = live.find((r) => r.status === 'ok')
  const lastTried = live[0]
  const lastFailed = lastTried?.status === 'failed' ? lastTried : undefined
  const usage = statNumber(live.find((r) => statNumber(r, 'usage_pct') !== null), 'usage_pct')
  const tokenProblem = lastFailed && lastFailed.stats?.error_kind === 'auth'

  return (
    <Panel
      id={entry.id}
      title={entry.name}
      note={entry.kind === 'internal' ? 'Inside the platform' : 'External service'}
      actions={<Tag tone={STATUS_TONE[report.status]}>{CONNECTION_LABELS[report.status]}</Tag>}
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm">{entry.purpose}</p>
        <p className="text-sm text-[var(--color-muted)]">{report.detail}</p>
        {missing.length ? (
          <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Missing configuration: {missing.map((c, i) => <span key={c.name}>{i ? ', ' : ''}<code className={CODE}>{c.name}</code></span>)}. Set {missing.length === 1 ? 'it' : 'them'} in the deployment environment and redeploy.
          </p>
        ) : null}
        {entry.unverifiedNote ? <Caveat>{entry.unverifiedNote}</Caveat> : null}

        {entry.runProvider ? (
          <dl className={GRID2}>
            <Fact label="Last successful live call">{lastOk ? `${fmtWhen(lastOk.finished_at ?? lastOk.started_at)} (${lastOk.kind})` : 'None on record'}</Fact>
            <Fact label="Last attempted live call">{lastTried ? `${fmtWhen(lastTried.started_at)} (${lastTried.kind}, ${lastTried.status})` : 'None on record'}</Fact>
            <Fact label="Error details">{lastFailed?.error ?? 'No error on the last live call'}</Fact>
            <Fact label="Rate-limit status">{usage === null ? 'Not reported by the API on any recorded call' : `${Math.round(usage)}% of the limit used, as last reported`}</Fact>
            <Fact label="Credential expiry">{tokenProblem ? 'The API rejected the credential on the last call. See the error.' : 'Not reported by this adapter. An expired token shows as an authentication error on the next call.'}</Fact>
          </dl>
        ) : null}

        <div className={GRID2}>
          <div>
            <h3 className={H3}>Configuration (environment variables)</h3>
            {credentials.required.length + credentials.optional.length ? (
              <ul className="space-y-1 text-sm">
                {credentials.required.map((c) => (
                  <li key={c.name} className="flex flex-wrap items-center gap-2"><code className={CODE}>{c.name}</code>{c.set ? <Tag tone="good">Set</Tag> : <Tag tone="wait">Not set</Tag>}<span className="text-xs text-[var(--color-muted)]">required</span></li>
                ))}
                {credentials.optional.map((c) => (
                  <li key={c.name} className="flex flex-wrap items-center gap-2"><code className={CODE}>{c.name}</code>{c.set ? <Tag tone="good">Set</Tag> : <Tag>Not set</Tag>}<span className="text-xs text-[var(--color-muted)]">optional</span></li>
                ))}
              </ul>
            ) : <p className="text-sm text-[var(--color-muted)]">None needed.</p>}
            {entry.clientSettings?.length ? (
              <p className="mt-2 text-xs text-[var(--color-muted)]">Per client, editable under <a href="#clients" className={LINK}>Client configuration</a>: {entry.clientSettings.join('; ')}.</p>
            ) : null}
          </div>
          <div>
            <h3 className={H3}>Permissions needed</h3>
            {entry.requiredPermissions.length ? (
              <ul className="list-disc space-y-1 pl-5 text-sm">{entry.requiredPermissions.map((p) => <li key={p}>{p}</li>)}</ul>
            ) : <p className="text-sm text-[var(--color-muted)]">None.</p>}
          </div>
        </div>

        {capabilities.length ? (
          <div>
            <h3 className={H3}>Capabilities</h3>
            <ul className="space-y-1.5 text-sm">
              {capabilities.map((c) => (
                <li key={c.key} className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
                  <span className="shrink-0">{c.available ? <Tag tone="good">Available</Tag> : <Tag>Not available</Tag>}</span>
                  <span>{c.label}{!c.available && c.reason ? <span className="text-[var(--color-muted)]"> - {c.reason}</span> : null}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <details>
          <summary className="cursor-pointer text-sm underline underline-offset-4">Setup instructions</summary>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm">{entry.setup.map((step) => <li key={step}>{step}</li>)}</ol>
          {entry.links?.length ? (
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {entry.links.map((l) => <li key={l.url}><a href={l.url} target="_blank" rel="noopener noreferrer" className={LINK}>{l.label}</a></li>)}
            </ul>
          ) : null}
          <p className="mt-2 text-xs text-[var(--color-muted)]">{entry.docsNote}</p>
        </details>

        {entry.facts?.length ? (
          <details>
            <summary className="cursor-pointer text-sm underline underline-offset-4">What is known, and how ({entry.facts.length})</summary>
            <ul className="mt-2 space-y-2 text-sm">
              {entry.facts.map((f) => (
                <li key={f.statement} className="flex flex-col gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-2"><Tag tone={VERIFY_TONE[f.state]}>{VERIFICATION_LABELS[f.state]}</Tag><span>{f.statement}</span></span>
                  <span className="text-xs text-[var(--color-muted)]">{f.source}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {children}

        {entry.runProvider ? (
          <div>
            <h3 className={H3}>History (last 10 runs)</h3>
            {runs.length ? (
              <div className={TABLE_WRAP}>
                <table className={TABLE}>
                  <thead><tr><th className={TH}>Started</th><th className={TH}>Kind</th><th className={TH}>Mode</th><th className={TH}>Client</th><th className={TH}>Result</th><th className={TH}>Detail</th></tr></thead>
                  <tbody>
                    {runs.slice(0, 10).map((r) => (
                      <tr key={r.id} id={`run-${r.id}`}>
                        <td className={`${TD} whitespace-nowrap`}>{fmtWhen(r.started_at)}</td>
                        <td className={TD}>{r.kind}</td>
                        <td className={TD}><ModeTag mode={r.mode} /></td>
                        <td className={TD}>{r.client_id ? clientName.get(r.client_id) ?? '—' : '—'}</td>
                        <td className={TD}><RunStatus run={r} /></td>
                        <td className={`${TD} min-w-48 break-words`}>{r.error ?? (summarise(r) || '—')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty>No call has been made yet. A run appears here every time a connection is tested or a sync or import is started, whether it works or not.</Empty>}
          </div>
        ) : null}
      </div>
    </Panel>
  )
}

function ClientConfiguration({ admin, clients, runs }: { admin: boolean; clients: ClientRow[]; runs: SyncRun[] }) {
  return (
    <Panel id="clients" title="Client configuration" note="Not secret, so kept per client in the database. Admin only; every change is in the activity log.">
      {clients.length ? (
        <div className="flex flex-col gap-3">
          {clients.map((c) => {
            const last = runs.find((r) => r.provider === 'meta' && r.client_id === c.id && (r.kind === 'sync' || r.kind === 'history'))
            const on = c.meta_sync_enabled !== false
            return (
              <details key={c.id} className="rounded border border-[var(--color-line)]">
                <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="font-medium">{c.name}</span>
                  {c.meta_ad_account ? <Tag tone={on ? 'good' : 'quiet'}>{on ? 'Meta sync on' : 'Meta sync off'}</Tag> : <Tag>No ad account</Tag>}
                  {c.higgsfield_project_url ? <Tag tone="info">Higgsfield project linked</Tag> : null}
                  <span className="text-xs text-[var(--color-muted)]">{last ? <>Last sync {fmtWhen(last.started_at)} <ModeTag mode={last.mode} /></> : 'Never synced'}</span>
                </summary>
                <div className="border-t border-[var(--color-line)] p-3">
                  {admin ? (
                    <form action={saveClientIntegration} className="flex flex-col gap-3">
                      <input type="hidden" name="client_id" value={c.id} />
                      <div className={GRID2}>
                        <Field label="Meta ad account id" hint="act_ followed by digits, as Business Settings shows it. Digits alone are accepted and stored with act_.">
                          <input name="meta_ad_account" className={INPUT} defaultValue={c.meta_ad_account ?? ''} placeholder="act_1234567890" pattern="(act_)?[0-9]{5,20}" inputMode="text" autoComplete="off" />
                        </Field>
                        <Field label="Meta page id" hint="Digits only. Optional.">
                          <input name="meta_page_id" className={INPUT} defaultValue={c.meta_page_id ?? ''} pattern="[0-9]{5,25}" inputMode="numeric" autoComplete="off" />
                        </Field>
                        <Field label="Higgsfield project link" hint="The https:// link to the client's project in Higgsfield. Opened from each brief.">
                          <input name="higgsfield_project_url" type="url" className={INPUT} defaultValue={c.higgsfield_project_url ?? ''} placeholder="https://" />
                        </Field>
                        <label className="flex items-center gap-2 self-end text-sm">
                          <input type="checkbox" name="meta_sync_enabled" value="1" defaultChecked={on} /> Sync this client from Meta
                        </label>
                      </div>
                      <p className="text-xs text-[var(--color-muted)]">Switching sync off keeps everything already synced. The scheduled worker and &quot;Sync now&quot; both respect it.</p>
                      <div><button type="submit" className={BUTTON_PRIMARY}>Save {c.name}</button></div>
                    </form>
                  ) : (
                    <dl className={GRID2}>
                      <Fact label="Meta ad account id">{c.meta_ad_account ?? 'Not set'}</Fact>
                      <Fact label="Meta page id">{c.meta_page_id ?? 'Not set'}</Fact>
                      <Fact label="Higgsfield project link">{c.higgsfield_project_url ?? 'Not set'}</Fact>
                      <Fact label="Meta sync">{on ? 'On' : 'Off'}</Fact>
                    </dl>
                  )}
                </div>
              </details>
            )
          })}
          {!admin ? <p className="text-xs text-[var(--color-muted)]">Changing these needs the admin permission (agency owner or marketing director).</p> : null}
        </div>
      ) : (
        <Empty action={<Link href="/marketing/clients" className={BUTTON}>Clients</Link>}>There are no clients yet. Add one, then configure it here.</Empty>
      )}
    </Panel>
  )
}

function FixtureFields() {
  return (
    <span className="flex flex-wrap items-center gap-2 rounded border border-red-300 bg-red-50 px-2 py-1 text-xs text-red-900">
      <label className="flex items-center gap-1"><input type="checkbox" name="fixture" value="1" /> FIXTURE - not live</label>
      <label className="flex items-center gap-1">Scenario
        <select name="scenario" className="rounded border border-red-300 bg-white px-1 py-0.5" defaultValue="ok">
          {FIXTURE_SCENARIOS.map((s) => <option key={s} value={s}>{FIXTURE_SCENARIO_LABELS[s]}</option>)}
        </select>
      </label>
    </span>
  )
}

function MetaActions({ admin, ready, fixtures, syncing, runs, checks, clientName }: { admin: boolean; ready: boolean; fixtures: boolean; syncing: ClientRow[]; runs: SyncRun[]; checks: AdCheck[]; clientName: Map<string, string> }) {
  const canRun = ready || fixtures
  return (
    <div className="flex flex-col gap-4 border-t border-[var(--color-line)] pt-4">
      <h3 className={H3}>Actions</h3>
      {!admin ? <p className="text-sm text-[var(--color-muted)]">Testing and syncing need the admin permission (agency owner or marketing director).</p> : null}
      {admin && canRun ? (
        <form action={testMetaConnection} className="flex flex-wrap items-end gap-2">
          <Field label="Test connection" hint="Checks the token and its permissions. Choose a client to check its ad account too.">
            <select name="client_id" className={INPUT} defaultValue="">
              <option value="">Token only</option>
              {syncing.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          {fixtures ? <FixtureFields /> : null}
          <button type="submit" className={BUTTON}>Test connection</button>
        </form>
      ) : null}
      {admin && !canRun ? (
        <p className="text-sm">Nothing can be tested or synced yet. Set the variables marked &quot;Not set&quot; above in the deployment environment and redeploy. Until then, use the <a href="#manual" className={LINK}>manual fallbacks</a>.</p>
      ) : null}
      {admin && fixtures && !ready ? <p className="text-xs text-red-900">Live calls are not configured: only fixture runs (tick FIXTURE) will work.</p> : null}

      <div>
        <h4 className="mb-1.5 text-sm font-medium">Clients with an ad account</h4>
        {syncing.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Client</th><th className={TH}>Last sync</th><th className={TH}>Sync now</th></tr></thead>
              <tbody>
                {syncing.map((c) => {
                  const last = runs.find((r) => r.client_id === c.id && (r.kind === 'sync' || r.kind === 'history'))
                  const on = c.meta_sync_enabled !== false
                  return (
                    <tr key={c.id}>
                      <td className={TD}><Link href={hrefFor('client', c.id, c.code)} className={LINK}>{c.name}</Link><div className="text-xs text-[var(--color-muted)]">{c.meta_ad_account}{on ? '' : ' · sync off'}</div></td>
                      <td className={TD}>{last ? <span className="flex flex-wrap items-center gap-1">{fmtWhen(last.started_at)} <RunStatus run={last} /> <ModeTag mode={last.mode} /></span> : 'Never'}</td>
                      <td className={TD}>
                        {admin && canRun && on ? (
                          <form action={syncNow} className="flex flex-wrap items-center gap-2">
                            <input type="hidden" name="client_id" value={c.id} />
                            <label className="sr-only" htmlFor={`days-${c.id}`}>Window</label>
                            <select id={`days-${c.id}`} name="days" className={`${INPUT} w-auto`} defaultValue="recent">
                              <option value="recent">Recent days (incremental)</option>
                              <option value="30">Last 30 days (history)</option>
                              <option value="90">Last 90 days (history)</option>
                            </select>
                            {fixtures ? <FixtureFields /> : null}
                            <button type="submit" className={BUTTON_PRIMARY}>Sync now</button>
                          </form>
                        ) : <span className="text-xs text-[var(--color-muted)]">{!on ? 'Sync is off for this client.' : admin ? 'Set the variables above first.' : 'Admin only.'}</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty action={<a href="#clients" className={BUTTON}>Client configuration</a>}>No client has a Meta ad account id yet. Enter it under Client configuration and the client appears here.</Empty>
        )}
        <p className="mt-2 text-xs text-[var(--color-muted)]">Every window can be synced again safely: a day already on file is replaced, never added to. Recent days are re-read every time because Meta revises them.</p>
      </div>

      <div>
        <h4 className="mb-1.5 text-sm font-medium">Manual confirmations and Meta&apos;s status</h4>
        <p className="mb-2 text-xs text-[var(--color-muted)]">A person&apos;s confirmation of an ad&apos;s status is kept with its date. Meta&apos;s word is stored next to it. The status used is whichever is newer.</p>
        {checks.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Ad</th><th className={TH}>Status used</th><th className={TH}>Confirmed by a person</th><th className={TH}>Meta said</th></tr></thead>
              <tbody>
                {checks.map((a) => {
                  const basis = adStatusBasis(a)
                  return (
                    <tr key={a.id}>
                      <td className={TD}><Link href={hrefFor('ad', a.id, a.campaign_id)} className={LINK}>{a.name}</Link><div className="text-xs text-[var(--color-muted)]">{clientName.get(a.client_id) ?? ''}</div></td>
                      <td className={TD}><span className="flex flex-wrap items-center gap-1"><Tag>{a.publication_status.replace('_', ' ')}</Tag><span className="text-xs">{basis.basis === 'manual' ? 'from the confirmation' : 'from Meta'}</span></span></td>
                      <td className={`${TD} whitespace-nowrap`}>{fmtWhen(a.status_confirmed_at)}</td>
                      <td className={TD}><code className={CODE}>{a.external_status}</code> <span className="whitespace-nowrap text-xs text-[var(--color-muted)]">{fmtWhen(a.external_status_at)}</span></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-[var(--color-muted)]">No ad has both a manual confirmation and a status from Meta.</p>}
      </div>

      <div className="text-sm">
        <h4 className="mb-1 font-medium">Disconnecting</h4>
        <p className="text-[var(--color-muted)]">
          There is no disconnect button because the token is not held here. To disconnect entirely, remove <code className={CODE}>MARKETING_META_ACCESS_TOKEN</code> from the deployment environment and redeploy, and revoke the system-user token in Meta Business Settings. To stop one client, switch its sync off under Client configuration; what was already synced is kept.
        </p>
      </div>
    </div>
  )
}

function LibraryActions({ admin, ready, treatments }: { admin: boolean; ready: boolean; treatments: Treatment[] }) {
  if (!admin) return <p className="text-sm text-[var(--color-muted)]">Testing and importing need the admin permission.</p>
  if (!ready) {
    return (
      <p className="border-t border-[var(--color-line)] pt-4 text-sm">
        Nothing can be imported yet. Set the variables marked &quot;Not set&quot; above and redeploy. Until then, <Link href="/marketing/research" className={LINK}>add research by hand</Link>.
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-4 border-t border-[var(--color-line)] pt-4">
      <h3 className={H3}>Actions</h3>
      <form action={testAdLibrary} className="flex flex-wrap items-end gap-2">
        <Field label="Test connection" hint="One small search, to see whether Meta answers for this country.">
          <input name="country" className={`${INPUT} w-24`} defaultValue="BG" maxLength={2} required aria-label="Country code" />
        </Field>
        <button type="submit" className={BUTTON}>Test connection</button>
      </form>
      <form action={importFromAdLibrary} className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">Import from Ad Library</h4>
        <div className={GRID2}>
          <Field label="Search words" hint="As a patient or a clinic would write them, for example: алайнери"><input name="terms" className={INPUT} required minLength={2} /></Field>
          <Field label="Country" hint="Two-letter code."><input name="country" className={INPUT} defaultValue="BG" maxLength={2} required /></Field>
          <Field label="Treatment" hint="Optional. Filed under this treatment.">
            <select name="treatment_id" className={INPUT} defaultValue="">
              <option value="">Not set</option>
              {treatments.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
        </div>
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-[var(--color-muted)]">
          <li>Imported: advertiser (page name), body text, headline, link caption, delivery start and stop dates, platforms, languages, and the link to Meta&apos;s snapshot.</li>
          <li>Not imported: spend, impressions, reach or results. Meta is reported not to return them for commercial advertisements, and how long an ad ran says nothing about whether it works.</li>
          <li>Coverage: commercial advertisements are reported to be returned only for delivery in the EU and the UK. Not verified against Meta&apos;s pages; a test search per country settles it.</li>
          <li>Results are saved as unreviewed research. Advertisements already on file are skipped. Nothing is scraped and no snapshot page is fetched.</li>
        </ul>
        <div><button type="submit" className={BUTTON_PRIMARY}>Import</button></div>
      </form>
    </div>
  )
}

function HiggsfieldNote({ ready }: { ready: boolean }) {
  return (
    <div className="flex flex-col gap-2 border-t border-[var(--color-line)] pt-4 text-sm">
      <h3 className={H3}>Where it is used</h3>
      <p>
        {ready
          ? 'Open a brief in Creative studio: "Generate with Higgsfield" sends its production prompt, and "Check status" fetches the result when it is ready. Each request spends credits on the Higgsfield API account.'
          : 'Generation through the API is not configured, so briefs show the manual workflow only.'}{' '}
        <Link href="/marketing/studio" className={LINK}>Creative studio</Link>
      </p>
      <p className="text-xs text-[var(--color-muted)]">A generated file is a draft linked to its brief, exactly like an upload. Nothing here publishes it or puts it on an ad.</p>
    </div>
  )
}
