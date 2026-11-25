import { KnowledgeFields } from '../form'
import { createKnowledge } from '../actions'
import { BUTTON_PRIMARY, Field, INPUT, Notice, PageHeader, Panel } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'

export const dynamic = 'force-dynamic'

export default async function NewKnowledge({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const [{ can }, q] = await Promise.all([requireMarketing(), searchParams])
  return (
    <>
      <PageHeader
        title="New knowledge item"
        crumbs={[['Marketing intelligence', '/marketing/intelligence']]}
        lead="A new item is a draft. It becomes master intelligence when someone with that permission approves the exact text."
      />
      <Notice error={q.error} ok={q.ok} />
      {can('write') ? (
        <Panel>
          <form action={createKnowledge} className="flex flex-col gap-4">
            <Field label="Code" hint="A stable identifier that never changes: 2-40 capital letters, digits and hyphens. Other items refer to this one by it.">
              <input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9\-]{1,39}" placeholder="OFFER-CLARITY" className={`${INPUT} max-w-xs font-mono uppercase`} />
            </Field>
            <KnowledgeFields />
            <div><button type="submit" className={BUTTON_PRIMARY}>Save as draft</button></div>
          </form>
        </Panel>
      ) : (
        <Panel><p className="text-sm text-[var(--color-muted)]">Your role can read the library but not add to it.</p></Panel>
      )}
    </>
  )
}
