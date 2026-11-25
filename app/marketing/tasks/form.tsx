import { BUTTON_PRIMARY, Field, GRID2, INPUT, TEXTAREA } from '@/components/marketing/ui'
import type { Task } from '@/lib/marketing/types'
import { LINK_KINDS, RECURRENCES, TASK_CATEGORIES, TASK_KINDS, TASK_PRIORITIES, title, type ClientLite, type Person } from './shared'

/**
 * The one task form, used to create and to edit. Plain inputs posted to a
 * server action; nothing here needs a script.
 */

export interface TaskFormProps {
  action: (form: FormData) => Promise<void>
  back: string
  submit: string
  task?: Partial<Task>
  clients: ClientLite[]
  staff: Person[]
  /** Open tasks this one could wait on. */
  blockers: Pick<Task, 'id' | 'title'>[]
  assets: { id: string; title: string }[]
  /** Where the current link points, in words, when there is one. */
  linkedLabel?: string | null
}

export function TaskForm({ action, back, submit, task = {}, clients, staff, blockers, assets, linkedLabel }: TaskFormProps) {
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="back" value={back} />
      {task.id ? <input type="hidden" name="id" value={task.id} /> : null}
      {/* A link preset by the page the task was started from is kept unless something else is chosen below. */}
      {!task.id && task.entity_type && task.entity_id ? (
        <>
          <input type="hidden" name="entity_type" value={task.entity_type} />
          <input type="hidden" name="entity_id" value={task.entity_id} />
        </>
      ) : null}
      <div className={GRID2}>
        <Field label="Title" wide>
          <input name="title" required maxLength={200} defaultValue={task.title ?? ''} className={INPUT} />
        </Field>
        <Field label="Details" hint="A web address typed here becomes a link. Files are not attached to tasks: they live in the Creative Library, and an asset can be linked below." wide>
          <textarea name="body" defaultValue={task.body ?? ''} className={`${TEXTAREA} min-h-28`} />
        </Field>
        <Field label="Client">
          <select name="client_id" defaultValue={task.client_id ?? ''} className={INPUT}>
            <option value="">No client (agency work)</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Assignee" hint="Someone other than you is notified.">
          <select name="assignee_id" defaultValue={task.assignee_id ?? ''} className={INPUT}>
            <option value="">Unassigned</option>
            {staff.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </Field>
        <Field label="Category">
          <select name="category" defaultValue={task.category ?? 'general'} className={INPUT}>
            {TASK_CATEGORIES.map((c) => <option key={c} value={c}>{title(c)}</option>)}
          </select>
        </Field>
        <Field label="Kind" hint="An event is a date on the calendar rather than work to do.">
          <select name="kind" defaultValue={task.kind ?? 'task'} className={INPUT}>
            {TASK_KINDS.map((k) => <option key={k} value={k}>{title(k)}</option>)}
          </select>
        </Field>
        <Field label="Priority">
          <select name="priority" defaultValue={task.priority ?? 'normal'} className={INPUT}>
            {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{title(p)}</option>)}
          </select>
        </Field>
        <Field label="Due date">
          <input type="date" name="due_date" defaultValue={task.due_date ?? ''} className={INPUT} />
        </Field>
        <Field label="Repeats" hint="When a repeating task is completed, the next one is created with the next date.">
          <select name="recurrence" defaultValue={task.recurrence ?? ''} className={INPUT}>
            <option value="">Does not repeat</option>
            {RECURRENCES.map((r) => <option key={r} value={r}>{title(r)}</option>)}
          </select>
        </Field>
        <Field label="Blocked by" hint="A task that waits on an open task cannot be started until that one is done.">
          <select name="blocked_by" defaultValue={task.blocked_by ?? ''} className={INPUT}>
            <option value="">Nothing</option>
            {blockers.map((b) => <option key={b.id} value={b.id}>{b.title.slice(0, 80)}</option>)}
          </select>
        </Field>
        <Field label="Link to a record" hint={`Paste the address of its page in the Marketing OS (${Object.values(LINK_KINDS).slice(0, 7).join(', ').toLowerCase()}).${linkedLabel ? ` Currently linked: ${linkedLabel}. Leave empty to keep it.` : ''}`}>
          <input name="link" placeholder="/marketing/studio/…" className={INPUT} />
        </Field>
        <Field label="Or link an asset from the Creative Library">
          <select name="asset_id" defaultValue="" className={INPUT}>
            <option value="">No asset</option>
            {assets.map((a) => <option key={a.id} value={a.id}>{a.title.slice(0, 80)}</option>)}
          </select>
        </Field>
        {task.id && task.entity_type ? (
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" name="unlink" value="1" /> Remove the current link
          </label>
        ) : null}
      </div>
      <div><button type="submit" className={BUTTON_PRIMARY}>{submit}</button></div>
    </form>
  )
}
