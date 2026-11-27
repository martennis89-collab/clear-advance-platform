import { Field, GRID2, INPUT, TEXTAREA } from '@/components/marketing/ui'
import { humanise } from '@/components/marketing/strategy-tags'
import { EVIDENCE_CLASSES, KNOWLEDGE_CATEGORIES, type Knowledge } from '@/lib/marketing/types'

/** The fields of a knowledge item, shared by "new" and "edit" so the two cannot drift apart. */
export function KnowledgeFields({ item }: { item?: Knowledge }) {
  return (
    <div className={GRID2}>
      <Field label="Title" wide><input name="title" required defaultValue={item?.title} className={INPUT} /></Field>
      <Field label="Body" wide hint="State the claim, when it applies and when it does not.">
        <textarea name="body" defaultValue={item?.body} className={`${TEXTAREA} min-h-48`} />
      </Field>
      <Field label="Category">
        <select name="category" required defaultValue={item?.category ?? ''} className={INPUT}>
          <option value="" disabled>Choose…</option>
          {KNOWLEDGE_CATEGORIES.map((c) => <option key={c} value={c}>{humanise(c)}</option>)}
        </select>
      </Field>
      <Field label="Evidence class" hint="What kind of claim this is. An external opinion is not a platform rule.">
        <select name="evidence_class" required defaultValue={item?.evidence_class ?? 'internal_hypothesis'} className={INPUT}>
          {Object.entries(EVIDENCE_CLASSES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </Field>
      <Field label="Confidence">
        <select name="confidence" defaultValue={item?.confidence ?? 'medium'} className={INPUT}>
          <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
        </select>
      </Field>
      <Field label="Tags" hint="Separated by commas."><input name="tags" defaultValue={item?.tags.join(', ')} className={INPUT} /></Field>
      <Field label="Source" hint="Who or what says so."><input name="source" defaultValue={item?.source ?? ''} className={INPUT} /></Field>
      <Field label="Source link"><input name="source_url" type="url" inputMode="url" placeholder="https://" defaultValue={item?.source_url ?? ''} className={INPUT} /></Field>
      <Field label="Treatments" hint="Treatment codes, separated by commas. Empty: applies to all."><input name="treatments" defaultValue={item?.treatments.join(', ')} className={INPUT} /></Field>
      <Field label="Markets" hint="For example BG. Empty: applies everywhere."><input name="markets" defaultValue={item?.markets.join(', ')} className={INPUT} /></Field>
      <Field label="Related items" wide hint="Codes of other knowledge items, separated by commas."><input name="related" defaultValue={item?.related.join(', ')} className={INPUT} /></Field>
    </div>
  )
}
