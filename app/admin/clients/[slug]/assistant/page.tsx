import Link from 'next/link'
import { notFound } from 'next/navigation'
import Script from 'next/script'
import type { AssistantRow } from '@/lib/assistant/config'
import { assistantGloballyEnabled } from '@/lib/assistant/http'
import type { KnowledgeEntry } from '@/lib/assistant/knowledge'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

/**
 * One client's chat assistant, seen from the Clear Advance side.
 *
 * Read-only on purpose. It answers "what state is this in?", lists the recent
 * conversations (each opens to its full record), and lets an operator talk to
 * the assistant in preview. Approving knowledge and switching the
 * assistant on are deliberate acts done outside this page (ASSISTANT.md) -
 * this pilot does not put a "publish" button next to unreviewed clinical text.
 */
export default async function AdminAssistantPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const supabase = await createSupabaseServerClient()

  const { data: organization } = await supabase
    .from('organizations')
    .select('id, name, slug')
    .eq('slug', slug)
    .maybeSingle()
  if (!organization) notFound()

  const { data: assistantRow } = await supabase
    .from('assistants')
    .select('*')
    .eq('organization_id', organization.id)
    .order('created_at')
    .limit(1)
    .maybeSingle()
  const assistant = assistantRow as AssistantRow | null

  const back = (
    <Link href={`/admin/clients/${slug}`} className="text-xs text-[var(--color-muted)] underline underline-offset-4">
      {organization.name}
    </Link>
  )

  if (!assistant) {
    return (
      <section className="flex flex-col gap-6">
        <div>
          {back}
          <h1 className="mt-2 text-lg font-medium tracking-tight">Chat assistant</h1>
        </div>
        <p className="text-sm text-[var(--color-muted)]">
          No assistant has been set up for this client. Seed one with{' '}
          <code>npm run assistant:seed -- {slug}</code> (see ASSISTANT.md). It is created disabled, with
          every knowledge entry as a draft.
        </p>
      </section>
    )
  }

  const { data: knowledgeRows } = await supabase
    .from('assistant_knowledge')
    .select('id, organization_id, slug, category, kind, title, body, status')
    .eq('service', assistant.service)
    .eq('locale', assistant.locale)
    .or(`organization_id.eq.${organization.id},organization_id.is.null`)
    .order('kind')
    .order('slug')
  const knowledge = (knowledgeRows ?? []) as KnowledgeEntry[]
  const count = (status: string) => knowledge.filter((entry) => entry.status === status).length

  const today = new Date().toISOString().slice(0, 10)
  const { data: usage } = await supabase
    .from('assistant_usage_daily')
    .select('sessions, messages, tokens_in, tokens_out, leads, knowledge_gaps')
    .eq('assistant_id', assistant.id)
    .eq('day', today)
    .maybeSingle()

  // The last conversations, newest first. Sessions are purged after 30 days, so
  // this is never a long list; fifty is a page, not a report.
  const { data: sessionRows } = await supabase
    .from('assistant_sessions')
    .select('id, mode, created_at, message_count, knowledge_gaps, cta_shown, lead_id')
    .eq('assistant_id', assistant.id)
    .order('created_at', { ascending: false })
    .limit(50)
  const conversations = (sessionRows ?? []) as Array<{
    id: string
    mode: 'public' | 'preview'
    created_at: string
    message_count: number
    knowledge_gaps: number
    cta_shown: boolean
    lead_id: string | null
  }>
  const when = (value: string) =>
    new Date(value).toLocaleString('en-GB', {
      timeZone: 'Europe/Sofia',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })

  const globallyOn = assistantGloballyEnabled()
  const modelReady = Boolean(process.env.OPENAI_API_KEY && process.env.ASSISTANT_OPENAI_MODEL)
  const live = globallyOn && assistant.enabled
  const row = 'grid grid-cols-[13rem_1fr] gap-y-2 text-sm'
  const muted = 'text-[var(--color-muted)]'
  const panel = 'rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-5'

  return (
    <section className="flex flex-col gap-6">
      <div>
        {back}
        <h1 className="mt-2 text-lg font-medium tracking-tight">
          Chat assistant <span className={muted}>· {assistant.service}</span>
        </h1>
      </div>

      <div className={panel}>
        <h2 className="text-sm font-medium">State</h2>
        <dl className={`mt-3 ${row}`}>
          <dt className={muted}>Public</dt>
          <dd>{live ? 'LIVE - visitors can talk to it' : 'Off - visitors see nothing'}</dd>
          <dt className={muted}>Platform switch</dt>
          <dd>{globallyOn ? 'on' : 'off'} <span className={muted}>(ASSISTANT_ENABLED)</span></dd>
          <dt className={muted}>This assistant</dt>
          <dd>{assistant.enabled ? 'enabled' : 'disabled'}</dd>
          <dt className={muted}>Model</dt>
          <dd>
            {modelReady
              ? (assistant.model ?? process.env.ASSISTANT_OPENAI_MODEL)
              : 'not configured - preview uses the offline stand-in outside production'}
          </dd>
          <dt className={muted}>Allowed pages</dt>
          <dd className="break-all">{assistant.allowed_origins.join(', ') || 'none'}</dd>
          <dt className={muted}>Daily ceilings</dt>
          <dd>
            {assistant.max_sessions_per_day} sessions · {assistant.max_messages_per_session} messages per session ·{' '}
            {assistant.max_tokens_per_day.toLocaleString('en-GB')} tokens
          </dd>
          <dt className={muted}>Today</dt>
          <dd>
            {usage
              ? `${usage.sessions} sessions · ${usage.messages} messages · ${(Number(usage.tokens_in) + Number(usage.tokens_out)).toLocaleString('en-GB')} tokens · ${usage.leads} enquiries · ${usage.knowledge_gaps} unanswered`
              : 'no activity'}
          </dd>
        </dl>
      </div>

      <div className={panel}>
        <h2 className="text-sm font-medium">Embed</h2>
        <p className={`mt-2 text-sm ${muted}`}>
          One tag on the client&apos;s page. The id selects the assistant and authorises nothing; the page must
          also be on the allow-list above.
        </p>
        <pre className="mt-3 overflow-x-auto rounded bg-[var(--color-line)]/40 p-3 text-xs">
          {`<script src="${process.env.APP_BASE_URL ?? ''}/assistant/widget.js"\n        data-assistant="${assistant.public_id}" defer></script>`}
        </pre>
      </div>

      <div className={panel}>
        <h2 className="text-sm font-medium">
          Knowledge <span className={muted}>· {count('approved')} approved · {count('draft')} draft · {count('archived')} archived</span>
        </h2>
        <p className={`mt-2 text-sm ${muted}`}>
          Visitors are only ever answered from approved entries. Drafts are visible in the preview below so they
          can be reviewed.
        </p>
        <ul className="mt-3 flex flex-col divide-y divide-[var(--color-line)] text-sm">
          {knowledge.map((entry) => (
            <li key={entry.id} className="py-2">
              <details>
                <summary className="cursor-pointer">
                  <span
                    className={`mr-2 rounded border border-[var(--color-line)] px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
                      entry.status === 'approved' ? '' : muted
                    }`}
                  >
                    {entry.status}
                  </span>
                  {entry.title}{' '}
                  <span className={muted}>
                    · {entry.organization_id ? 'this clinic' : 'shared'} · {entry.kind} · {entry.slug}
                  </span>
                </summary>
                <p className="mt-2 whitespace-pre-wrap">{entry.body}</p>
              </details>
            </li>
          ))}
        </ul>
      </div>

      <div className={panel}>
        <h2 className="text-sm font-medium">
          Conversations <span className={muted}>· last {conversations.length}, kept for 30 days</span>
        </h2>
        <p className={`mt-2 text-sm ${muted}`}>
          Every conversation, with what the visitor asked, what the assistant answered and what the visitor did.
          Open one to read it. Times are Europe/Sofia.
        </p>
        {conversations.length === 0 ? (
          <p className={`mt-3 text-sm ${muted}`}>No conversations yet.</p>
        ) : (
          <ul className="mt-3 flex flex-col divide-y divide-[var(--color-line)] text-sm">
            {conversations.map((conversation) => (
              <li key={conversation.id} className="py-2">
                <Link
                  href={`/admin/clients/${slug}/assistant/conversations/${conversation.id}`}
                  className="underline underline-offset-4"
                >
                  {when(conversation.created_at)}
                </Link>{' '}
                <span className={muted}>
                  · {conversation.mode === 'preview' ? 'operator preview' : 'visitor'} · {conversation.message_count}{' '}
                  {conversation.message_count === 1 ? 'message' : 'messages'}
                  {conversation.knowledge_gaps > 0 ? ` · ${conversation.knowledge_gaps} unanswered` : ''}
                </span>
                {conversation.lead_id ? ' · sent an enquiry' : ''}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={panel}>
        <h2 className="text-sm font-medium">Preview</h2>
        <p className={`mt-2 text-sm ${muted}`}>
          The chat button at the bottom right of this page is this assistant in preview: it reads drafts as well
          as approved entries, works while the assistant is off, and any enquiry it sends is stored as test data.
          Use invented names and numbers only - a preview with a model configured sends what you type to the
          model provider.
        </p>
      </div>

      <Script
        src="/assistant/widget.js"
        strategy="afterInteractive"
        data-preview-endpoint={`/admin/clients/${slug}/assistant/preview?service=${assistant.service}`}
      />
    </section>
  )
}
