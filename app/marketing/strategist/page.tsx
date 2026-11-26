import Link from 'next/link'
import { BUTTON, BUTTON_PRIMARY, BUTTON_SMALL, CODE, Caveat, Empty, Figure, GRID4, LINK, Notice, PageHeader, Panel, TABLE, TABLE_WRAP, TD, TEXTAREA, TH, Tag, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { aiStatus } from '@/lib/marketing/ai/provider'
import { MAX_QUESTION, readRefs } from '@/lib/marketing/ai/strategist'
import { hrefFor } from '@/lib/marketing/links'
import { fmtCount } from '@/lib/marketing/metrics'
import { list } from '@/lib/marketing/service'
import type { Activity } from '@/lib/marketing/types'
import { askStrategist, createDraft } from './actions'

export const dynamic = 'force-dynamic'
// A model that reasons before it answers can take longer than the default limit on a server action.
export const maxDuration = 300

/**
 * The AI strategist: questions about the agency's own marketing records.
 *
 * It answers from records retrieved for each question and shows which. With
 * no AI configured, the same records are listed without a model, and the page
 * says so. It cannot act: anything it proposes is a draft that a person
 * creates, one button at a time.
 */

interface Message { id: string; conversation_id: string; role: 'user' | 'assistant'; content: string; refs: unknown; created_at: string }
interface Usage { provider: string; model: string | null; tokens_in: number; tokens_out: number; ok: boolean; created_at: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DRAFT_LABEL: Record<string, string> = { task: 'Task', concept: 'Concept', experiment: 'Experiment', brief_note: 'Note on a brief' }

/** A price per million tokens from the environment, or null. Nothing is assumed when it is not set. */
function price(name: string): number | null {
  const raw = process.env[name]?.trim()
  const n = raw ? Number(raw) : NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}

export default async function StrategistPage({ searchParams }: { searchParams: Promise<{ c?: string; q?: string; error?: string; ok?: string }> }) {
  const { db, can, session } = await requireMarketing()
  const q = await searchParams
  const status = aiStatus()
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString()

  const [messages, usage, audit, clients] = await Promise.all([
    // Row level security returns the asker's own conversations and nobody else's.
    list<Message>(db.from('mkt_ai_messages').select('*').eq('user_id', session.id).order('created_at', { ascending: false }).limit(400), 'messages'),
    list<Usage>(db.from('mkt_ai_usage').select('provider, model, tokens_in, tokens_out, ok, created_at').gte('created_at', since).order('created_at', { ascending: false }).limit(2000), 'usage'),
    list<Activity>(db.from('mkt_activity').select('*').in('action', ['ai.answered', 'ai.draft_created']).order('created_at', { ascending: false }).limit(25), 'audit'),
    list<{ code: string; name: string; status: string }>(db.from('mkt_clients').select('code, name, status').order('name'), 'clients'),
  ])

  const conversations = new Map<string, { id: string; title: string; last: string; turns: number }>()
  for (const m of [...messages].reverse()) {
    const c = conversations.get(m.conversation_id)
    if (!c) conversations.set(m.conversation_id, { id: m.conversation_id, title: m.role === 'user' ? m.content : 'Conversation', last: m.created_at, turns: 1 })
    else { c.last = m.created_at; c.turns++ }
  }
  const recent = [...conversations.values()].sort((a, b) => b.last.localeCompare(a.last))
  const current = q.c && UUID.test(q.c) && conversations.has(q.c) ? q.c : null
  const thread = current ? messages.filter((m) => m.conversation_id === current).reverse() : []

  const example = clients.find((c) => c.status === 'active') ?? clients[0]
  const who = example?.name ?? 'a client'
  const suggestions = [
    `What should we test next for ${who}?`,
    `Which Invisalign angles have never been tested for ${who}?`,
    'What creatives are currently in production?',
    `What is the main bottleneck in the funnel for ${who}?`,
    'Which concepts have promising evidence across clinics?',
    'What should be produced next week?',
  ]

  const calls = usage.length
  const failed = usage.filter((u) => !u.ok).length
  const tokensIn = usage.reduce((n, u) => n + Number(u.tokens_in), 0)
  const tokensOut = usage.reduce((n, u) => n + Number(u.tokens_out), 0)
  const [priceIn, priceOut] = [price('MARKETING_AI_PRICE_IN_PER_MTOK'), price('MARKETING_AI_PRICE_OUT_PER_MTOK')]
  const cost = priceIn !== null && priceOut !== null ? (tokensIn * priceIn + tokensOut * priceOut) / 1_000_000 : null
  const usesAi = status.on && can('write')

  return (
    <>
      <PageHeader
        title="AI strategist"
        crumbs={[['Marketing OS', '/marketing']]}
        lead="Ask about the agency's own records: coverage, production, experiments, performance, research. Every answer lists the records it was built from."
        actions={current ? <Link href="/marketing/strategist" className={BUTTON}>New conversation</Link> : null}
      />
      <Notice error={q.error} ok={q.ok} />

      <div className="flex flex-col gap-2 rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          {usesAi
            ? <><Tag tone="good">AI on</Tag><span>{status.provider}, model <code className={CODE}>{status.model}</code></span></>
            : <><Tag tone="wait">AI off</Tag><span>{status.on ? 'Your role is read-only, so your answers come from records only.' : 'AI is not configured — answers come from records only.'}</span></>}
        </p>
        {!status.on ? <p className="text-xs text-[var(--color-muted)]">{status.reason} Set these in the deployment environment; see <Link href="/marketing/integrations#ai" className={LINK}>Integrations</Link>.</p> : null}
        <p className="text-xs text-[var(--color-muted)]">
          The strategist cannot publish advertisements, change budgets, send messages or approve anything. Those actions are not available to it at all. It may propose drafts; each is created only when a person presses its button, under that person&apos;s permissions. No patient-level data exists in the Marketing OS for it to read.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <Panel title="Your conversations">
          {recent.length ? (
            <ul className="-mx-1 flex flex-col gap-0.5 text-sm">
              {recent.slice(0, 30).map((c) => (
                <li key={c.id}>
                  <Link href={`/marketing/strategist?c=${c.id}`} aria-current={c.id === current ? 'page' : undefined} className={`block rounded px-2 py-1.5 hover:bg-[var(--color-page)] ${c.id === current ? 'bg-[var(--color-page)] font-medium' : ''}`}>
                    <span className="line-clamp-2 break-words">{c.title}</span>
                    <span className="text-xs text-[var(--color-muted)]">{fmtWhen(c.last)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-[var(--color-muted)]">None yet. Conversations are private to the person who asked.</p>}
        </Panel>

        <div className="flex min-w-0 flex-col gap-4">
          {thread.length ? (
            <ol className="flex flex-col gap-3">
              {thread.map((m, i) => <li key={m.id} id={i === thread.length - 1 ? 'latest' : undefined}><MessageView message={m} conversationId={current!} canWrite={can('write')} /></li>)}
            </ol>
          ) : (
            <Empty>
              Ask a question below, or start from one of the suggestions. Name the client when the question is about one; the strategist retrieves records for the client it finds in the question.
            </Empty>
          )}

          <Panel title={current ? 'Ask a follow-up' : 'Ask a question'}>
            <form action={askStrategist} className="flex flex-col gap-3">
              <input type="hidden" name="conversation_id" value={current ?? ''} />
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-xs font-medium text-[var(--color-muted)]">Question</span>
                <textarea name="question" className={TEXTAREA} required maxLength={MAX_QUESTION} defaultValue={current ? '' : (q.q ?? '').slice(0, MAX_QUESTION)} placeholder="What should we test next for …?" />
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <button type="submit" className={BUTTON_PRIMARY}>Ask</button>
                <span className="text-xs text-[var(--color-muted)]">{usesAi ? 'The question and the matching records are sent to the AI provider.' : 'Nothing is sent to a model.'}</span>
              </div>
            </form>
            {!current ? (
              <div className="mt-4">
                <p className="mb-1.5 text-xs font-medium text-[var(--color-muted)]">Suggestions</p>
                <ul className="flex flex-wrap gap-2">
                  {suggestions.map((s) => <li key={s}><Link href={`/marketing/strategist?q=${encodeURIComponent(s)}`} className={BUTTON_SMALL}>{s}</Link></li>)}
                </ul>
              </div>
            ) : null}
          </Panel>
        </div>
      </div>

      <Panel title="AI usage, last 30 days" note="Every call to a model by anyone in the workspace, successful or not.">
        <dl className={GRID4}>
          <Figure label="Calls" value={fmtCount(calls)} note={failed ? `${failed} failed` : 'none failed'} />
          <Figure label="Tokens in" value={fmtCount(tokensIn)} />
          <Figure label="Tokens out" value={fmtCount(tokensOut)} />
          <Figure
            label="Estimated cost"
            value={cost === null ? '—' : cost.toFixed(2)}
            note={cost === null ? 'Price not configured. Set MARKETING_AI_PRICE_IN_PER_MTOK and MARKETING_AI_PRICE_OUT_PER_MTOK.' : 'An estimate from the configured prices per million tokens, in their currency. The provider\'s invoice is the fact.'}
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
                  const href = draft && a.entity_type && a.entity_id && ['task', 'experiment', 'brief'].includes(a.entity_type) ? hrefFor(a.entity_type, a.entity_id) : null
                  return (
                    <tr key={a.id}>
                      <td className={`${TD} whitespace-nowrap`}>{fmtWhen(a.created_at)}</td>
                      <td className={TD}>{draft ? <Tag tone="info">Draft created by a person</Tag> : <Tag>AI answer</Tag>}</td>
                      <td className={TD}>{a.actor_id === session.id ? 'You' : a.actor_id ? `Staff ${a.actor_id.slice(0, 4)}` : '—'}</td>
                      <td className={TD}>
                        {draft
                          ? <>{DRAFT_LABEL[String(d.draft_type)] ?? 'Draft'} {href ? <Link href={href} className={LINK}>open</Link> : null}</>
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

function MessageView({ message, conversationId, canWrite }: { message: Message; conversationId: string; canWrite: boolean }) {
  if (message.role === 'user') {
    return (
      <div className="rounded border border-[var(--color-line)] bg-[var(--color-page)] px-4 py-3">
        <p className="mb-1 text-xs text-[var(--color-muted)]">You asked · {fmtWhen(message.created_at)}</p>
        <p className="whitespace-pre-wrap break-words text-sm">{message.content}</p>
      </div>
    )
  }
  const { meta, refs } = readRefs(message.refs)
  const ai = meta?.mode === 'ai'
  return (
    <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3">
      <p className="mb-2 flex flex-wrap items-center gap-2 text-xs text-[var(--color-muted)]">
        {ai ? <Tag tone="wait">AI-generated — check against the linked records</Tag> : <Tag tone="info">Answered from records, without AI</Tag>}
        {ai && meta?.model ? <span>{meta.provider}, {meta.model}</span> : null}
        {meta?.fallback ? <span>The AI call failed ({meta.fallback.replaceAll('_', ' ')}).</span> : null}
        <span>{fmtWhen(message.created_at)}</span>
      </p>
      <div className="whitespace-pre-wrap break-words text-sm leading-6">{message.content}</div>

      <div className="mt-3 border-t border-[var(--color-line)] pt-2">
        <p className="mb-1 text-xs font-medium text-[var(--color-muted)]">Records this answer was built from</p>
        {refs.length ? (
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {refs.map((r) => <li key={`${r.kind}:${r.id}`}><Link href={hrefFor(r.kind, r.id, r.ref)} className={LINK}>{r.label}</Link></li>)}
          </ul>
        ) : <p className="text-xs text-[var(--color-muted)]">No record matched the question.</p>}
      </div>

      {meta?.drafts?.length ? (
        <div className="mt-3 border-t border-[var(--color-line)] pt-2">
          <p className="mb-1.5 text-xs font-medium text-[var(--color-muted)]">Drafts the model proposed. Nothing has been created unless it says so.</p>
          <ul className="flex flex-col gap-2">
            {meta.drafts.map((d, i) => {
              const made = meta.created?.[String(i)]
              return (
                <li key={i} className="rounded border border-[var(--color-line)] px-3 py-2 text-sm">
                  <p className="flex flex-wrap items-center gap-2"><Tag>{DRAFT_LABEL[d.type]}</Tag><span className="font-medium break-words">{d.title}</span></p>
                  {d.body ? <p className="mt-1 whitespace-pre-wrap break-words text-xs text-[var(--color-muted)]">{d.body}</p> : null}
                  <p className="mt-1 text-xs text-[var(--color-muted)]">{[d.client_code && `client ${d.client_code}`, d.treatment_code && `treatment ${d.treatment_code}`, d.angle_code && `angle ${d.angle_code}`, d.brief_code && `brief ${d.brief_code}`].filter(Boolean).join(' · ')}</p>
                  <div className="mt-2">
                    {made ? (
                      <Tag tone="good">Created as a draft</Tag>
                    ) : canWrite ? (
                      <form action={createDraft}>
                        <input type="hidden" name="conversation_id" value={conversationId} />
                        <input type="hidden" name="message_id" value={message.id} />
                        <input type="hidden" name="index" value={i} />
                        <button type="submit" className={BUTTON_SMALL}>Create this draft</button>
                      </form>
                    ) : <span className="text-xs text-[var(--color-muted)]">Your role cannot create records.</span>}
                  </div>
                </li>
              )
            })}
          </ul>
          <Caveat>A draft is created in its draft state (a to-do task, a draft experiment, a concept held for review, a comment on a brief) and is logged as an AI proposal approved by you. Review it before anyone relies on it.</Caveat>
        </div>
      ) : null}
    </div>
  )
}
