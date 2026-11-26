import Link from 'next/link'
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, CODE, Caveat, Empty, Fact, Field, GRID2, INPUT, LINK, Notice, PageHeader, Panel, TABLE, TABLE_WRAP, TD, TH, Tag, fmtWhen, type Tone } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { INTEGRATIONS, credentialState, type IntegrationEntry } from '@/lib/marketing/integrations/registry'
import { CONNECTION_LABELS, type ConnectionStatus, type StatusReport, type SyncRun } from '@/lib/marketing/integrations/types'
import { list } from '@/lib/marketing/service'
import type { Client, Treatment } from '@/lib/marketing/types'
import { importFromAdLibrary, stopSyncing, syncNow, testAdLibrary, testMetaConnection } from './actions'

export const dynamic = 'force-dynamic'
// "Sync now" for ninety days is several requests to Meta inside one server action.
export const maxDuration = 300

/**
 * The Integration Centre: what the Marketing OS can reach, what it cannot, and
 * how anyone would know.
 *
 * Every status on this page is derived, on the server, from two things: which
 * environment variables are set (a yes or a no, never a value) and the runs
 * recorded in mkt_sync_runs. "Connected" appears only when the most recent
 * LIVE call succeeded. A run against a test fixture is listed, tagged as a
 * fixture, and counts for nothing.
 */

const STATUS_TONE: Record<ConnectionStatus, Tone> = { not_configured: 'quiet', configured_unverified: 'wait', connected: 'good', error: 'stop' }

function ModeTag({ mode }: { mode: SyncRun['mode'] }) {
  return mode === 'fixture' ? <Tag tone="stop">FIXTURE — not live</Tag> : <Tag tone="quiet">Live</Tag>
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
  if (run.kind === 'sync' && n('ads_seen') !== null) return `${n('campaigns_seen')} campaigns, ${n('ads_seen')} ads, ${n('figures_written')} daily figures`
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

  const [runs, clients, treatments] = await Promise.all([
    list<SyncRun>(db.from('mkt_sync_runs').select('*').order('started_at', { ascending: false }).limit(300), 'sync runs'),
    list<Client>(db.from('mkt_clients').select('*').order('name'), 'clients'),
    list<Treatment>(db.from('mkt_treatments').select('*').eq('archived', false).order('sort'), 'treatments'),
  ])
  const clientName = new Map(clients.map((c) => [c.id, c.name]))
  const syncing = clients.filter((c) => c.meta_ad_account && c.status !== 'archived')
  const candidates = clients.filter((c) => !c.meta_ad_account && c.status !== 'archived')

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
        lead="What the Marketing OS is connected to, what each connection can and cannot do, and the record of every call. Credentials live in the deployment environment; this page shows only whether each is set."
      />
      <Notice error={q.error} ok={q.ok} />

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
          The Marketing OS reads from Meta. It does not create campaigns or ads, change budgets or pause anything, and it sends nothing about patients to any ad platform. Those are not switched off; they are not built.
        </p>
      </Panel>

      <Panel title="Manual fallbacks" note="Everything below works with no credentials at all." id="manual">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li><Link href="/marketing/campaigns/import" className={LINK}>Import a performance CSV</Link> exported from Ads Manager: spend, impressions and clicks per ad per day. Importing the same file twice replaces the same days.</li>
          <li><Link href="/marketing/campaigns" className={LINK}>Link ads by hand</Link> on a campaign&apos;s page: add an ad, give it its Meta ad id and choose its concept.</li>
          <li><Link href="/marketing/research" className={LINK}>Add competitor research by hand</Link>: paste the copy and the link to the advertisement.</li>
          <li><Link href="/marketing/studio" className={LINK}>Export a production prompt</Link> from a brief and generate the creative in Higgsfield, then upload it in the <Link href="/marketing/library" className={LINK}>Creative library</Link>.</li>
          <li><Link href="/marketing/strategist" className={LINK}>Ask the strategist</Link>: without an AI key it answers from records only.</li>
        </ul>
      </Panel>

      {states.map(({ entry, mine, report }) => (
        <IntegrationPanel key={entry.id} entry={entry} runs={mine} report={report} env={env} clientName={clientName}>
          {entry.id === 'meta' ? <MetaActions admin={admin} ready={entry.capabilities(env).some((c) => c.key === 'verify' && c.available)} syncing={syncing} candidates={candidates} runs={mine} /> : null}
          {entry.id === 'meta_ad_library' ? <LibraryActions admin={admin} ready={entry.capabilities(env).some((c) => c.key === 'search' && c.available)} treatments={treatments} /> : null}
        </IntegrationPanel>
      ))}
    </>
  )
}

function IntegrationPanel({ entry, runs, report, env, clientName, children }: {
  entry: IntegrationEntry; runs: SyncRun[]; report: StatusReport; env: Record<string, string | undefined>; clientName: Map<string, string>; children?: React.ReactNode
}) {
  const credentials = credentialState(entry, env)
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
        {entry.unverifiedNote ? <Caveat>{entry.unverifiedNote}</Caveat> : null}

        {entry.runProvider ? (
          <dl className={GRID2}>
            <Fact label="Last successful live call">{lastOk ? `${fmtWhen(lastOk.finished_at ?? lastOk.started_at)} (${lastOk.kind})` : 'None on record'}</Fact>
            <Fact label="Last attempted live call">{lastTried ? `${fmtWhen(lastTried.started_at)} (${lastTried.kind}, ${lastTried.status})` : 'None on record'}</Fact>
            <Fact label="Error details">{lastFailed?.error ?? 'No error on the last live call'}</Fact>
            <Fact label="Rate-limit status">{usage === null ? 'Not reported by the API on any recorded call' : `${Math.round(usage)}% of the limit used, as last reported`}</Fact>
            <Fact label="Token expiry">{tokenProblem ? 'The API rejected the token on the last call. See the error.' : 'Not reported by the API. Check the token in Meta Business Settings.'}</Fact>
          </dl>
        ) : null}

        <div className={GRID2}>
          <div>
            <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Credentials (environment variables)</h3>
            {credentials.required.length + credentials.optional.length ? (
              <ul className="space-y-1 text-sm">
                {credentials.required.map((c) => (
                  <li key={c.name} className="flex flex-wrap items-center gap-2"><code className={CODE}>{c.name}</code>{c.set ? <Tag tone="good">Set</Tag> : <Tag tone="wait">Not set</Tag>}</li>
                ))}
                {credentials.optional.map((c) => (
                  <li key={c.name} className="flex flex-wrap items-center gap-2"><code className={CODE}>{c.name}</code>{c.set ? <Tag tone="good">Set</Tag> : <Tag>Not set</Tag>}<span className="text-xs text-[var(--color-muted)]">optional</span></li>
                ))}
              </ul>
            ) : <p className="text-sm text-[var(--color-muted)]">None needed.</p>}
          </div>
          <div>
            <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Permissions needed</h3>
            {entry.requiredPermissions.length ? (
              <ul className="list-disc space-y-1 pl-5 text-sm">{entry.requiredPermissions.map((p) => <li key={p}>{p}</li>)}</ul>
            ) : <p className="text-sm text-[var(--color-muted)]">None.</p>}
          </div>
        </div>

        {capabilities.length ? (
          <div>
            <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Capabilities</h3>
            <ul className="space-y-1.5 text-sm">
              {capabilities.map((c) => (
                <li key={c.key} className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
                  <span className="shrink-0">{c.available ? <Tag tone="good">Available</Tag> : <Tag>Not available</Tag>}</span>
                  <span>{c.label}{!c.available && c.reason ? <span className="text-[var(--color-muted)]"> — {c.reason}</span> : null}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <details>
          <summary className="cursor-pointer text-sm underline underline-offset-4">Setup instructions</summary>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm">{entry.setup.map((step) => <li key={step}>{step}</li>)}</ol>
          <p className="mt-2 text-xs text-[var(--color-muted)]">{entry.docsNote}</p>
        </details>

        {children}

        {entry.runProvider ? (
          <div>
            <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">History (last 10 runs)</h3>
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

function MetaActions({ admin, ready, syncing, candidates, runs }: { admin: boolean; ready: boolean; syncing: Client[]; candidates: Client[]; runs: SyncRun[] }) {
  if (!admin) return <p className="text-sm text-[var(--color-muted)]">Testing and syncing need the admin permission (agency owner or marketing director).</p>
  return (
    <div className="flex flex-col gap-4 border-t border-[var(--color-line)] pt-4">
      <h3 className="text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Actions</h3>
      {ready ? (
        <form action={testMetaConnection} className="flex flex-wrap items-end gap-2">
          <Field label="Test connection" hint="Checks the token and its permissions. Choose a client to check its ad account too.">
            <select name="client_id" className={INPUT} defaultValue="">
              <option value="">Token only</option>
              {syncing.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <button type="submit" className={BUTTON}>Test connection</button>
        </form>
      ) : (
        <p className="text-sm">Nothing can be tested or synced yet. Set the variables marked &quot;Not set&quot; above in the deployment environment (Vercel &gt; Project &gt; Settings &gt; Environment Variables) and redeploy. Until then, use the <a href="#manual" className={LINK}>manual fallbacks</a>.</p>
      )}

      <div>
        <h4 className="mb-1.5 text-sm font-medium">Clients being synced</h4>
        {syncing.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Client</th><th className={TH}>Last sync</th><th className={TH}>Sync now</th><th className={TH}>Stop syncing</th></tr></thead>
              <tbody>
                {syncing.map((c) => {
                  const last = runs.find((r) => r.client_id === c.id && r.kind === 'sync' && r.mode === 'live')
                  return (
                    <tr key={c.id}>
                      <td className={TD}><Link href={`/marketing/clients/${c.code}`} className={LINK}>{c.name}</Link><div className="text-xs text-[var(--color-muted)]">Ad account on file</div></td>
                      <td className={TD}>{last ? <>{fmtWhen(last.started_at)} <RunStatus run={last} /></> : 'Never'}</td>
                      <td className={TD}>
                        {ready ? (
                          <form action={syncNow} className="flex flex-wrap items-center gap-2">
                            <input type="hidden" name="client_id" value={c.id} />
                            <label className="sr-only" htmlFor={`days-${c.id}`}>Window</label>
                            <select id={`days-${c.id}`} name="days" className={`${INPUT} w-auto`} defaultValue="7">
                              <option value="7">Last 7 days</option>
                              <option value="30">Last 30 days</option>
                              <option value="90">Last 90 days (history)</option>
                            </select>
                            <button type="submit" className={BUTTON_PRIMARY}>Sync now</button>
                          </form>
                        ) : <span className="text-xs text-[var(--color-muted)]">Set the variables above first.</span>}
                      </td>
                      <td className={TD}>
                        <form action={stopSyncing} className="flex flex-wrap items-center gap-2">
                          <input type="hidden" name="client_id" value={c.id} />
                          <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" name="confirm" value="1" required /> Remove the ad account id from this client</label>
                          <button type="submit" className={BUTTON_DANGER}>Stop syncing</button>
                        </form>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty action={candidates.length ? <Link href={`/marketing/clients/${candidates[0].code}?tab=profile`} className={BUTTON}>Open {candidates[0].name}&apos;s profile</Link> : <Link href="/marketing/clients" className={BUTTON}>Clients</Link>}>
            No client has a Meta ad account id yet. Enter it on the client&apos;s profile and the client appears here.
          </Empty>
        )}
      </div>

      <div className="text-sm">
        <h4 className="mb-1 font-medium">Disconnecting</h4>
        <p className="text-[var(--color-muted)]">
          There is no disconnect button because the token is not held here. To disconnect entirely, remove <code className={CODE}>MARKETING_META_ACCESS_TOKEN</code> from the deployment environment in Vercel and redeploy, and revoke the system-user token in Meta Business Settings. &quot;Stop syncing&quot; above only removes one client&apos;s ad account id; what was already synced is kept.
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
      <h3 className="text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">Actions</h3>
      <form action={testAdLibrary} className="flex flex-wrap items-end gap-2">
        <Field label="Test connection" hint="One small search, to see whether Meta answers for this country.">
          <input name="country" className={`${INPUT} w-24`} defaultValue="BG" maxLength={2} required />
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
        <p className="text-xs text-[var(--color-muted)]">Results are saved as unreviewed research. Advertisements already on file are skipped. No spend or performance is imported, because Meta does not publish it for commercial advertisements.</p>
        <div><button type="submit" className={BUTTON_PRIMARY}>Import</button></div>
      </form>
    </div>
  )
}
