import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * What an assistant is allowed to know.
 *
 * Retrieval is intentionally plain. A service's knowledge base is a few dozen
 * short entries - small enough to hand the model whole, which is both the most
 * reliable retrieval there is (nothing relevant can be missed) and the easiest
 * to reason about. Only when a base outgrows the budget below does it fall back
 * to picking the entries that share the most words with the question. There is
 * no vector store, because nothing here needs one yet.
 *
 * The public path reads through `assistant_knowledge_published`, which returns
 * approved rows only and has no parameter that could ask for anything else.
 */

export interface KnowledgeEntry {
  id: string
  organization_id: string | null
  slug: string
  category: string
  kind: 'clinical' | 'clinic' | 'commercial'
  title: string
  body: string
  status: 'draft' | 'approved' | 'archived'
}

/** Characters of knowledge sent with a turn. Roughly 6-7k tokens of Cyrillic. */
export const KNOWLEDGE_BUDGET_CHARS = 24000

export async function loadKnowledge(
  admin: SupabaseClient,
  args: { organizationId: string; service: string; locale: string; mode: 'public' | 'preview' },
): Promise<KnowledgeEntry[]> {
  const { data, error } = await admin.rpc(
    args.mode === 'preview' ? 'assistant_knowledge_preview' : 'assistant_knowledge_published',
    { p_organization: args.organizationId, p_service: args.service, p_locale: args.locale },
  )
  if (error) throw new Error(`knowledge lookup failed: ${error.code ?? 'unknown'}`)
  const rows = (data ?? []) as KnowledgeEntry[]
  // Belt and braces for the one rule that matters most. The function already
  // filters; if it ever stopped, a draft still could not reach a visitor.
  return args.mode === 'public' ? rows.filter((row) => row.status === 'approved') : rows
}

/** Lower-cased word stems. Crude on purpose: enough to rank, cheap to explain. */
export function stems(text: string): string[] {
  // Four letters keeps inflected Bulgarian forms together (цена/цената, вноски/вноска).
  return (text.toLowerCase().match(/[a-zа-я0-9]{3,}/gi) ?? []).map((word) => word.slice(0, 4))
}

export function scoreEntry(entry: KnowledgeEntry, queryStems: Set<string>): number {
  let score = 0
  for (const stem of new Set(stems(`${entry.title} ${entry.category}`))) {
    if (queryStems.has(stem)) score += 3
  }
  for (const stem of new Set(stems(entry.body))) {
    if (queryStems.has(stem)) score += 1
  }
  return score
}

/**
 * The entries to send with this turn. Everything, while everything fits.
 * Clinic and commercial facts are kept first when it does not: a visitor is
 * more harmed by a missing "we do not have a confirmed price" than by a missing
 * paragraph on how attachments work.
 */
export function selectKnowledge(
  entries: KnowledgeEntry[],
  query: string,
  budget = KNOWLEDGE_BUDGET_CHARS,
): KnowledgeEntry[] {
  const size = (entry: KnowledgeEntry) => entry.title.length + entry.body.length + 40
  const total = entries.reduce((sum, entry) => sum + size(entry), 0)
  if (total <= budget) return entries

  const queryStems = new Set(stems(query))
  const ranked = [...entries].sort((a, b) => {
    const tenant = Number(b.kind !== 'clinical') - Number(a.kind !== 'clinical')
    if (tenant !== 0) return tenant
    return scoreEntry(b, queryStems) - scoreEntry(a, queryStems)
  })
  const chosen: KnowledgeEntry[] = []
  let used = 0
  for (const entry of ranked) {
    if (used + size(entry) > budget) continue
    chosen.push(entry)
    used += size(entry)
  }
  return chosen
}

export function renderKnowledge(entries: KnowledgeEntry[]): string {
  return entries
    .map((entry) => `### ${entry.title} [${entry.kind}/${entry.category}]\n${entry.body}`)
    .join('\n\n')
}
