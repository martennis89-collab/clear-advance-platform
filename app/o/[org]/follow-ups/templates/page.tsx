import Link from 'next/link'
import { MUTED } from '@/components/followups/styles'
import { canManageOrg, requireOrgMember } from '@/lib/auth'
import { FU_PURPOSES } from '@/lib/followups/domain'
import { listTemplates, provisionClinic } from '@/lib/followups/library'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

/**
 * The clinic's own copies of the message templates.
 *
 * A list, by purpose. Each copy starts as a draft of the master wording and
 * stays a draft until an owner publishes it; until then nothing can use it.
 */
export default async function FollowupTemplatesPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const context = await requireOrgMember(org)
  const { organization } = context
  const locale = organization.locale
  const t = (bg: string, english: string) => (locale === 'en' ? english : bg)
  const supabase = await createSupabaseServerClient()

  // Adds only what is missing, so a master template added later reaches this clinic too.
  if (canManageOrg(context)) await provisionClinic(supabase, organization.id)
  const templates = await listTemplates(supabase, organization.id)

  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-medium tracking-tight">{t('Шаблони', 'Templates')}</h1>
        <p className={MUTED}>
          {t(
            'Текстовете, които клиниката изпраща. Променяте само своето копие; нищо не се изпраща, докато собственик не публикува текста.',
            'The wording your clinic sends. You change only your own copy; nothing is sent until an owner publishes the wording.',
          )}
        </p>
      </div>

      {FU_PURPOSES.map((purpose) => {
        const mine = templates.filter((template) => template.purpose === purpose.key)
        if (!mine.length) return null
        return (
          <div key={purpose.key} className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
            <div className="border-b border-[var(--color-line)] px-4 py-3">
              <h2 className="text-sm font-medium">{purpose.label[locale]}</h2>
              <p className="text-xs text-[var(--color-muted)]">{purpose.text[locale]}</p>
            </div>
            <table className="w-full min-w-[34rem] border-collapse text-sm">
              <tbody>
                {mine.map((template) => (
                  <tr key={template.id} className="border-b border-[var(--color-line)] last:border-0">
                    <td className="px-4 py-3">
                      <Link href={`/o/${org}/follow-ups/templates/${template.id}`} className="underline underline-offset-4">
                        {template.name}
                      </Link>
                      <p className="text-xs text-[var(--color-muted)]">{template.subject}</p>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {template.published ? (
                        <span className="text-emerald-800">{t(`Публикувана версия ${template.published}`, `Version ${template.published} published`)}</span>
                      ) : (
                        <span className="text-[var(--color-muted)]">{t('Не е публикуван', 'Not published')}</span>
                      )}
                      {template.draft ? <span className="text-[var(--color-muted)]"> · {t('има чернова', 'has a draft')}</span> : null}
                    </td>
                    <td className="px-4 py-3 text-xs text-[var(--color-muted)]">
                      {template.modified ? t('Променен спрямо образеца', 'Changed from the master') : t('Като образеца', 'Same as the master')}
                      {template.masterNewer ? ` · ${t('има по-нов образец', 'a newer master exists')}` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
    </section>
  )
}
