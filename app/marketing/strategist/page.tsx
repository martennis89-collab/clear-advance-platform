import Link from 'next/link'
import { BUTTON, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Empty, Figure, GRID4, INPUT, LINK, Notice, PageHeader, Panel, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { DRAFT_LABELS, checkDraft, type DraftCheck, type DraftProposal } from '@/lib/marketing/ai/drafts'
import { AI_ERROR_HELP, FIXTURE_LABEL, aiStatus, type AiErrorKind } from '@/lib/marketing/ai/provider'
import { MAX_QUESTION, NO_AI_LABEL, loadModelOverride, readRefs, type MessageMeta } from '@/lib/marketing/ai/strategist'
import { hrefFor } from '@/lib/marketing/links'
import { fmtCount } from '@/lib/marketing/metrics'
import { list } from '@/lib/marketing/service'
import type { Activity } from '@/lib/marketing/types'
import { askStrategist, createDraft, setAiModel } from './actions'
import { SubmitButton } from './submit'

export const dynamic = 'force-dynamic'
// A model that reasons before it answers can take longer than the default limit on a server action. The provider's own timeout (two minutes) ends the call well inside this.
export const maxDuration = 300

/**
 * The AI strategist: questions about the agency's own marketing records.
 *
 * It answers from records retrieved for each question and shows which. With
 * no AI configured, the same records are listed without a model, and the page
 * says so. It cannot act: anything it proposes is a draft that a person
 * creates, one button at a time.
 *
 * The page does bounded work on load and nothing after it: fixed limits on
 * every query, no polling, no refresh, and no link prefetching (each link here
 * is to this same dynamic page, and prefetching thirty of them kept the
 * network busy long after the page had loaded).
 */

interface Message { id: string; conversation_id: string; role: 'user' | 'assistant'; content: string; refs: unknown; created_at: string }
interface Usage { provider: string; model: string | null; tokens_in: number; tokens_out: number; ok: boolean; created_at: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Long codes, ids and variable names wrap instead of widening a phone screen. */
const WRAP = 'min-w-0 [overflow-wrap:anywhere]'
const LIMITS = { conversations: 30, questions: 300, thread: 60, checks: 25, usage: 1000 }

const SECTIONS: [string, string, string][] = [
  ['What is known', 'Facts from records', 'info'],
  ['What is inferred', 'Inference', 'wait'],
  ['What is recommended and why', 'Recommendations', 'good'],
  ['What information is missing', 'Missing information', 'quiet'],
]

/** Split an answer at its four headings so facts, inference and recommendations are shown apart. Text before the first heading is a preamble. */
function sections(content: string): { heading: string | null; body: string }[] {
  const out: { heading: string | null; body: string }[] = [{ heading: null, body: '' }]
  for (const line of content.split('\n')) {
    const h = SECTIONS.find(([title]) => line.trim().replace(/^#+\s*/, '').replace(/[:*]+$/g, '').replace(/^\*+/, '').trim() === title)
    if (h) out.push({ heading: h[0], body: '' })
    else out[out.length - 1].body += `${line}\n`
  }
  return out.map((s) => ({ ...s, body: s.body.trim() })).filter((s) => s.heading || s.body)
}

/** A price per million tokens from the environment, or null. Nothing is assumed when it is not set. */
function price(name: string): number | null {
  const raw = process.env[name]?.trim()
  const n = raw ? Number(raw) : NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}

export default async function StrategistPage({ searchParams }: { searchParams: Promise<{ c?: string; q?: string; error?: string; ok?: string }> }) {
  const { db, can, session } = await requireMarketing()
  const q = await searchParams
  const override = await loadModelOverride(db)
  const status = aiStatus(process.env, override)
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const wanted = q.c && UUID.test(q.c) ? q.c : null

  const [questions, threadDesc, usage, audit, clients] = await Promise.all([
    // Row level security returns the asker's own conversations and nobody else's. Questions only, for the list.
    list<Message>(db.from('mkt_ai_messages').select('id, conversation_id, role, content, created_at').eq('user_id', session.id).eq('role', 'user').order('created_at', { ascending: false }).limit(LIMITS.questions), 'messages'),
    wanted ? list<Message>(db.from('mkt_ai_messages').select('*').eq('conversation_id', wanted).eq('user_id', session.id).order('created_at', { ascending: false }).limit(LIMITS.thread), 'thread') : Promise.resolve([]),
    list<Usage>(db.from('mkt_ai_usage').select('provider, model, tokens_in, tokens_out, ok, created_at').gte('created_at', since).order('created_at', { ascending: false }).limit(LIMITS.usage), 'usage'),
    list<Activity>(db.from('mkt_activity').select('*').in('action', ['ai.answered', 'ai.draft_created']).order('created_at', { ascending: false }).limit(25), 'audit'),
    list<{ code: string; name: string; status: string }>(db.from('mkt_clients').select('code, name, status').order('name').limit(200), 'clients'),
  ])

  const conversations = new Map<string, { id: string; title: string; last: string }>()
  for (const m of [...questions].reverse()) {
    const c = conversations.get(m.conversation_id)
    if (!c) conversations.set(m.conversation_id, { id: m.conversation_id, title: m.content, last: m.created_at })
    else c.last = m.created_at
  }
  const recent = [...conversations.values()].sort((a, b) => b.last.localeCompare(a.last)).slice(0, LIMITS.conversations)
  const thread = [...threadDesc].reverse()
  const current = thread.length ? wanted : null

  // Every proposal still to be created is checked against the records now, so the page says whether it can be created before anyone presses.
  const checks = new Map<string, DraftCheck>()
  let budget = LIMITS.checks
  for (const m of thread) {
    const { meta } = readRefs(m.refs)
    for (const [i, d] of (meta?.drafts ?? []).entries()) {
      if (meta?.created?.[String(i)] || budget-- <= 0) continue
      checks.set(`${m.id}:${i}`, await checkDraft(db, d))
    }
  }

  const example = clients.find((c) => c.status === 'active') ?? clients[0]
  const who = example?.name ?? 'a client'
  const suggestions = [
    'What are we testing for each client?',
    `Which angles have not been tested for ${who}?`,
    'Which creatives are in production?',
    'Which creatives are awaiting approval?',
    `What should we produce next for ${who}?`,
    'Which experiments require review?',
    'Which campaigns have insufficient delivery?',
    'Which campaigns have poor downstream conversion?',
    'Which concepts or hooks are being repeated too much?',
    'What are the most relevant next actions for each client?',
  ]

  const calls = usage.length
  const failed = usage.filter((u) => !u.ok).length
  const real = usage.filter((u) => u.provider !== 'fixture')
  const tokensIn = real.reduce((n, u) => n + Number(u.tokens_in), 0)
  const tokensOut = real.reduce((n, u) => n + Number(u.tokens_out), 0)
  const [priceIn, priceOut] = [price('MARKETING_AI_PRICE_IN_PER_MTOK'), price('MARKETING_AI_PRICE_OUT_PER_MTOK')]
  const cost = priceIn !== null && priceOut !== null ? (tokensIn * priceIn + tokensOut * priceOut) / 1_000_000 : null
  const usesAi = status.on && can('write')

  return (
    <>
      <PageHeader
        title="AI strategist"
        crumbs={[['Marketing OS', '/marketing']]}
        lead="Ask about the agency's own records: coverage, production, approvals, experiments, delivery, conversion. Every answer lists the records it was built from."
        actions={current ? <Link href="/marketing/strategist" prefetch={false} className={BUTTON}>New conversation</Link> : null}
      />
      <Notice error={q.error} ok={q.ok} />

      <div className={`flex flex-col gap-2 rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm ${WRAP}`}>
        <p className="flex flex-wrap items-center gap-2">
          {usesAi
            ? status.fixture
              ? <><Tag tone="wait">{FIXTURE_LABEL}</Tag><span>Answers are produced by rule, for testing the screens.</span></>
              : <><Tag tone="good">AI on</Tag><span className={WRAP}>{status.provider}{status.verified ? '' : ' (unverified adapter)'}, model <code className={CODE}>{status.model}</code>{status.modelSource === 'override' ? ' (chosen on this page)' : ''}</span></>
            : <><Tag tone="wait">AI off</Tag><span>{status.on ? 'Your role is read-only, so your answers come from records only.' : 'AI is not configured: answers come from records only.'}</span></>}
        </p>
        {!status.on || !status.verified ? <p className={`text-xs text-[var(--color-muted)] ${WRAP}`}>{status.reason} Set these in the deployment environment; see <Link href="/marketing/integrations#ai" prefetch={false} className={LINK}>Integrations</Link>.</p> : null}
        <p className="text-xs text-[var(--color-muted)]">
          The strategist cannot publish advertisements, change budgets, send messages or approve anything. Those actions are not available to it at all. It may propose drafts; each is created only when a person presses its button, under that person&apos;s permissions, and starts as a draft. No patient-level data exists in the Marketing OS for it to read.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <Panel title="Your conversations">
          {recent.length ? (
            <ul className="flex min-w-0 flex-col gap-0.5 text-sm">
              {recent.map((c) => (
                <li key={c.id} className="min-w-0">
                  <Link href={`/marketing/strategist?c=${c.id}`} prefetch={false} aria-current={c.id === current ? 'page' : undefined} className={`block min-w-0 rounded px-2 py-1.5 hover:bg-[var(--color-page)] ${c.id === current ? 'bg-[var(--color-page)] font-medium' : ''}`}>
                    <span className={`line-clamp-2 ${WRAP}`}>{c.title}</span>
                    <span className="block text-xs text-[var(--color-muted)]">{fmtWhen(c.last)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-[var(--color-muted)]">None yet. Conversations are private to the person who asked.</p>}
        </Panel>

        <div className="flex min-w-0 flex-col gap-4">
          {thread.length ? (
            <ol className="flex min-w-0 flex-col gap-3">
              {thread.length >= LIMITS.thread ? <li className="text-xs text-[var(--color-muted)]">Showing the latest {LIMITS.thread} messages of this conversation.</li> : null}
              {thread.map((m, i) => <li key={m.id} id={i === thread.length - 1 ? 'latest' : undefined} className="min-w-0"><MessageView message={m} conversationId={current!} canWrite={can('write')} checks={checks} /></li>)}
            </ol>
          ) : (
            <Empty>
              Ask a question below, or start from one of the suggestions. Name the client when the question is about one; without a name the answer covers every client.
            </Empty>
          )}

          <Panel title={current ? 'Ask a follow-up' : 'Ask a question'}>
            <form action={askStrategist} className="flex min-w-0 flex-col gap-3">
              <input type="hidden" name="conversation_id" value={current ?? ''} />
              <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span className="text-xs font-medium text-[var(--color-muted)]">Question</span>
                <textarea name="question" className={TEXTAREA} required maxLength={MAX_QUESTION} defaultValue={current ? '' : (q.q ?? '').slice(0, MAX_QUESTION)} placeholder="What should we produce next for …?" />
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <SubmitButton className={BUTTON_PRIMARY} busy={usesAi ? 'Asking… (up to two minutes)' : 'Reading records…'}>Ask</SubmitButton>
                <span className="text-xs text-[var(--color-muted)]">{usesAi ? (status.fixture ? 'Answered by the test adapter; nothing leaves the server.' : 'The question and the matching records are sent to the AI provider.') : 'Nothing is sent to a model.'}</span>
              </div>
            </form>
            {!current ? (
              <div className="mt-4 min-w-0">
                <p className="mb-1.5 text-xs font-medium text-[var(--color-muted)]">Suggestions</p>
                <ul className="flex min-w-0 flex-wrap gap-2">
                  {suggestions.map((s) => <li key={s} className="min-w-0 max-w-full"><Link href={`/marketing/strategist?q=${encodeURIComponent(s)}`} prefetch={false} className={`${BUTTON_SMALL} max-w-full text-left ${WRAP}`}>{s}</Link></li>)}
                </ul>
              </div>
            ) : null}
          </Panel>
        </div>
      </div>

      {can('admin') ? (
        <Panel title="Model" note="Which model the strategist uses. The key and the provider stay in the deployment environment; only the model name is stored here.">
          <form action={setAiModel} className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
              <span className="text-xs font-medium text-[var(--color-muted)]">Model override (empty: use MARKETING_AI_MODEL or the built-in default)</span>
              <input name="ai_model" className={INPUT} defaultValue={override ?? ''} maxLength={64} pattern="[a-z][a-z0-9._\-]{1,63}" placeholder={status.provider === 'anthropic' ? 'claude-opus-5-5' : 'model name'} />
            </label>
            <SubmitButton className={BUTTON} busy="Saving…">Save</SubmitButton>
          </form>
        </Panel>
      ) : null}

      <Panel title="AI usage, last 30 days" note="Every call to a model by anyone in the workspace, successful or not. Test adapter calls are counted but carry no tokens or cost.">
        <dl className={GRID4}>
          <Figure label="Calls" value={fmtCount(calls)} note={failed ? `${failed} failed` : 'none failed'} />
          <Figure label="Tokens in" value={fmtCount(tokensIn)} />
          <Figure label="Tokens out" value={fmtCount(tokensOut)} />
          <Figure
            label="Estimated cost"
            value={cost === null ? '—' : cost.toFixed(2)}
            note={<span className={WRAP}>{cost === null ? 'Not shown: set MARKETING_AI_PRICE_IN_PER_MTOK and MARKETING_AI_PRICE_OUT_PER_MTOK.' : 'An estimate from the configured prices per million tokens, in their currency. The provider\'s invoice is the fact.'}</span>}
          />
        </dl>
      </Panel>

      <Panel title="AI recommendations and what became of them" note="From the activity log. An answer is a recommendation; a draft is created only by a person.">
        {audit.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>When</th><th className={TH}>What</th><th className={TH}>By</th><th className={TH}>Detail</th></tr></thead>
              <tbody>
                {audit.map((a) => {
                  const d = a.detail as Record<string, unknown>
                  const draft = a.action === 'ai.draft_created'
                  const href = draft && a.entity_type && a.entity_id && ['task', 'experiment', 'brief', 'concept', 'report'].includes(a.entity_type) ? hrefFor(a.entity_type, a.entity_id) : null
                  return (
                    <tr key={a.id}>
                      <td className={`${TD} whitespace-nowrap`}>{fmtWhen(a.created_at)}</td>
                      <td className={TD}>{draft ? <Tag tone="info">Draft created by a person</Tag> : d.fixture ? <Tag>Test adapter answer</Tag> : <Tag>AI answer</Tag>}</td>
                      <td className={TD}>{a.actor_id === session.id ? 'You' : a.actor_id ? `Staff ${a.actor_id.slice(0, 4)}` : '—'}</td>
                      <td className={`${TD} ${WRAP}`}>
                        {draft
                          ? <>{DRAFT_LABELS[String(d.draft_type) as keyof typeof DRAFT_LABELS] ?? 'Draft'} {href && a.entity_type !== 'concept' ? <Link href={href} prefetch={false} className={LINK}>open</Link> : null}</>
                          : <>{String(d.model ?? '')}: {Number(d.refs ?? 0)} records cited, {Number(d.drafts_proposed ?? 0)} drafts proposed</>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-[var(--color-muted)]">No AI answer has been recorded yet. Answers given from records without AI are not listed here, because no model made a recommendation.</p>}
      </Panel>
    </>
  )
}

function AnswerBody({ content }: { content: string }) {
  const parts = sections(content)
  if (parts.length <= 1) return <div className={`whitespace-pre-wrap text-sm leading-6 ${WRAP}`}>{content}</div>
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {parts.map((p, i) => {
        const s = SECTIONS.find(([title]) => title === p.heading)
        return (
          <section key={i} className={`min-w-0 ${s ? 'rounded border border-[var(--color-line)] px-3 py-2' : ''}`} aria-label={s?.[1]}>
            {s ? <p className="mb-1 flex flex-wrap items-center gap-2 text-xs font-medium"><Tag tone={s[2] as 'info'}>{s[1]}</Tag><span className="text-[var(--color-muted)]">{s[0]}</span></p> : null}
            <div className={`whitespace-pre-wrap text-sm leading-6 ${WRAP}`}>{p.body || '—'}</div>
          </section>
        )
      })}
    </div>
  )
}

function DraftView({ draft, index, made, check, message, conversationId, canWrite }: { draft: DraftProposal; index: number; made: NonNullable<MessageMeta['created']>[string] | undefined; check: DraftCheck | undefined; message: Message; conversationId: string; canWrite: boolean }) {
  const refs = [draft.client_code && `client ${draft.client_code}`, draft.treatment_code && `treatment ${draft.treatment_code}`, draft.angle_code && `angle ${draft.angle_code}`, draft.concept_code && `concept ${draft.concept_code}`, draft.brief_code && `brief ${draft.brief_code}`, draft.category && `category ${draft.category}`, draft.period && `period ${draft.period.replace('_', ' ')}`].filter(Boolean)
  return (
    <li className="min-w-0 rounded border border-[var(--color-line)] px-3 py-2 text-sm">
      <p className="flex min-w-0 flex-wrap items-center gap-2"><Tag>{DRAFT_LABELS[draft.type] ?? draft.type}</Tag><span className={`font-medium ${WRAP}`}>{draft.title}</span></p>
      {draft.body ? <p className={`mt-1 whitespace-pre-wrap text-xs text-[var(--color-muted)] ${WRAP}`}>{draft.body}</p> : null}
      {draft.hypothesis ? <p className={`mt-1 text-xs ${WRAP}`}><span className="text-[var(--color-muted)]">Hypothesis:</span> {draft.hypothesis}</p> : null}
      {draft.hooks?.length || draft.items?.length ? (
        <ul className="mt-1 list-disc pl-5 text-xs">
          {[...(draft.hooks ?? []), ...(draft.items ?? [])].map((h, i) => <li key={i} className={WRAP}>{h}</li>)}
        </ul>
      ) : null}
      {refs.length ? <p className={`mt-1 text-xs text-[var(--color-muted)] ${WRAP}`}>{refs.join(' · ')}</p> : null}
      {check?.flags.length ? <p className="mt-1 flex flex-wrap gap-1">{check.flags.map((f) => <Tag key={f} tone="wait">{f}</Tag>)}</p> : null}
      {check?.notes.length ? <p className={`mt-1 text-xs text-[var(--color-muted)] ${WRAP}`}>{check.notes.join(' ')}</p> : null}
      <div className="mt-2">
        {made ? (
          <p className="flex flex-wrap items-center gap-2"><Tag tone="good">Created as a draft</Tag>{made.where ? <Link href={made.where} prefetch={false} className={`${LINK} text-xs`}>open it</Link> : null}</p>
        ) : check && !check.ok ? (
          <p className={`text-xs text-red-800 ${WRAP}`} role="note">Cannot be created: {check.problems.join('; ')}.</p>
        ) : !check ? (
          <p className="text-xs text-[var(--color-muted)]">Not checked on this page load (too many drafts); it is checked again when created.</p>
        ) : null}
        {!made && (!check || check.ok) ? (
          canWrite ? (
            <form action={createDraft} className="mt-1">
              <input type="hidden" name="conversation_id" value={conversationId} />
              <input type="hidden" name="message_id" value={message.id} />
              <input type="hidden" name="index" value={index} />
              <SubmitButton className={BUTTON_SMALL} busy="Creating…">Create this draft</SubmitButton>
            </form>
          ) : <span className="text-xs text-[var(--color-muted)]">Your role cannot create records.</span>
        ) : null}
      </div>
    </li>
  )
}

function MessageView({ message, conversationId, canWrite, checks }: { message: Message; conversationId: string; canWrite: boolean; checks: Map<string, DraftCheck> }) {
  if (message.role === 'user') {
    return (
      <div className="min-w-0 rounded border border-[var(--color-line)] bg-[var(--color-page)] px-4 py-3">
        <p className="mb-1 text-xs text-[var(--color-muted)]">You asked · {fmtWhen(message.created_at)}</p>
        <p className={`whitespace-pre-wrap text-sm ${WRAP}`}>{message.content}</p>
      </div>
    )
  }
  const { meta, refs } = readRefs(message.refs)
  const ai = meta?.mode === 'ai'
  const fallback = meta?.fallback as AiErrorKind | 'unknown' | undefined
  return (
    <div className="min-w-0 rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3">
      <p className="mb-2 flex min-w-0 flex-wrap items-center gap-2 text-xs text-[var(--color-muted)]">
        {ai && meta?.fixture ? <Tag tone="wait">{FIXTURE_LABEL}</Tag> : ai ? <Tag tone="wait">AI-generated: check against the linked records</Tag> : <Tag tone="info">{NO_AI_LABEL}</Tag>}
        {ai && meta?.model && !meta.fixture ? <span className={WRAP}>{meta.provider}, {meta.model}</span> : null}
        <span>{fmtWhen(message.created_at)}</span>
      </p>
      {fallback ? <p className={`mb-2 text-xs text-amber-900 ${WRAP}`}>The AI call failed ({fallback.replaceAll('_', ' ')}). {AI_ERROR_HELP[fallback] ?? AI_ERROR_HELP.unknown}</p> : null}
      <AnswerBody content={message.content} />

      <div className="mt-3 border-t border-[var(--color-line)] pt-2">
        <p className="mb-1 text-xs font-medium text-[var(--color-muted)]">Records this answer was built from</p>
        {refs.length ? (
          <ul className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs">
            {refs.map((r) => <li key={`${r.kind}:${r.id}`} className={`max-w-full ${WRAP}`}><Link href={hrefFor(r.kind, r.id, r.ref)} prefetch={false} className={LINK}>{r.label}</Link></li>)}
          </ul>
        ) : <p className="text-xs text-[var(--color-muted)]">No record matched the question.</p>}
      </div>

      {meta?.drafts?.length ? (
        <div className="mt-3 border-t border-[var(--color-line)] pt-2">
          <p className="mb-1.5 text-xs font-medium text-[var(--color-muted)]">Drafts {meta.fixture ? 'the test adapter' : 'the model'} proposed. Nothing has been created unless it says so.</p>
          <ul className="flex min-w-0 flex-col gap-2">
            {meta.drafts.map((d, i) => (
              <DraftView key={i} draft={d} index={i} made={meta.created?.[String(i)]} check={checks.get(`${message.id}:${i}`)} message={message} conversationId={conversationId} canWrite={canWrite} />
            ))}
          </ul>
          <Caveat>A draft is created in its first state (a to-do task, a draft brief or offer, a draft observational experiment, hooks or a concept held for review, a draft report) and is logged as an AI proposal approved by you. It is never approved, published or sent by being created.</Caveat>
        </div>
      ) : null}
    </div>
  )
}
