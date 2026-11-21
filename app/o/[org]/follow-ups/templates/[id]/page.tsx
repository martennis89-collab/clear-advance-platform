import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/followups/ActionForm'
import { TemplateEditor } from '@/components/followups/TemplateEditor'
import { BUTTON, MUTED, PANEL } from '@/components/followups/styles'
import { canManageOrg, requireOrgMember } from '@/lib/auth'
import { FU_PURPOSES } from '@/lib/followups/domain'
import { dressing, getTemplate, senderName } from '@/lib/followups/library'
import { SAMPLE_VALUES } from '@/lib/followups/templates'
import { FollowupError, getOrg, getSettings } from '@/lib/followups/store'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { saveTemplate } from '../../actions'

export const dynamic = 'force-dynamic'

/** One template: the wording, a live preview, and every version there has been. */
export default async function FollowupTemplatePage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org, id } = await params
  const context = await requireOrgMember(org)
  const { organization } = context
  const locale = organization.locale
  const en = locale === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)
  const supabase = await createSupabaseServerClient()

  let loaded: Awaited<ReturnType<typeof getTemplate>>
  try {
    loaded = await getTemplate(supabase, organization.id, id)
  } catch (err) {
    if (err instanceof FollowupError) notFound()
    throw err
  }
  const { template, versions, latest, master } = loaded
  if (!latest) notFound()

  const [info, settings] = [await getOrg(supabase, organization.id), await getSettings(supabase, organization.id)]
  const canEdit = canManageOrg(context)
  const canPublish = Boolean(context.session.profile?.is_platform_admin || context.role === 'owner' || context.role === 'admin')
  const purpose = FU_PURPOSES.find((p) => p.key === template.purpose)
  const when = (iso: string) => new Intl.DateTimeFormat(en ? 'en-GB' : 'bg-BG', { timeZone: organization.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
  const status: Record<string, string> = { draft: t('чернова', 'draft'), published: t('публикувана', 'published'), retired: t('заменена', 'replaced') }

  return (
    <section className="flex flex-col gap-6">
      <div>
        <Link href={`/o/${org}/follow-ups/templates`} className="text-xs text-[var(--color-muted)] underline underline-offset-4">
          {t('Всички шаблони', 'All templates')}
        </Link>
        <h1 className="mt-2 text-lg font-medium tracking-tight">{template.name}</h1>
        <p className={MUTED}>
          {purpose ? `${purpose.label[locale]} · ` : ''}
          {latest.status === 'draft'
            ? t(`Редактирате чернова (версия ${latest.number}). Публикуваната версия остава в сила, докато не публикувате тази.`, `You are editing a draft (version ${latest.number}). The published version stays in force until you publish this one.`)
            : t(`Публикувана е версия ${latest.number}. Първата промяна ще започне нова чернова.`, `Version ${latest.number} is published. Your first change starts a new draft.`)}
        </p>
      </div>

      <TemplateEditor
        // A saved draft or a restored version arrives as new initial text.
        key={`${latest.id}:${latest.updated_at}`}
        org={org}
        locale={locale}
        templateId={template.id}
        purpose={template.purpose}
        initial={{ subject: latest.subject, preview: latest.preview, body: latest.body }}
        sample={{ ...SAMPLE_VALUES, 'clinic.name': info.name, 'sender.display_name': senderName(info, settings) }}
        dressing={dressing(settings)}
        canEdit={canEdit}
        canPublish={canPublish}
        hasMaster={Boolean(master)}
      />

      <div className={PANEL}>
        <h2 className="text-sm font-medium">{t('Версии', 'Versions')}</h2>
        <p className="mt-1 text-xs text-[var(--color-muted)]">
          {t(
            'Публикувана версия никога не се променя. Вече изпратено съобщение пази точния си текст.',
            'A published version is never changed. A message already sent keeps its exact words.',
          )}
        </p>
        <ul className="mt-3 flex flex-col gap-3 text-sm">
          {versions.map((version) => (
            <li key={version.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-line)] pb-3 last:border-0 last:pb-0">
              <div>
                <p>
                  {t('Версия', 'Version')} {version.number} <span className="text-[var(--color-muted)]">· {status[version.status] ?? version.status}</span>
                </p>
                <p className="text-xs text-[var(--color-muted)]">
                  {version.subject}
                  {version.published_at ? ` · ${when(version.published_at)}` : ''}
                </p>
              </div>
              {canEdit && version.id !== latest.id ? (
                <ActionForm action={saveTemplate} hidden={{ org, template_id: template.id, intent: 'restore_version', version_id: version.id }}>
                  <button type="submit" className={BUTTON}>{t('Нова чернова от тази версия', 'New draft from this version')}</button>
                </ActionForm>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
