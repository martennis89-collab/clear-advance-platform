'use server'

import { run, safeBack, text } from '@/lib/marketing/actions'
import { MarketingError, must } from '@/lib/marketing/service'

/** Keep the current filtered page under a name, for the person who saved it only. */
export async function saveView(form: FormData) {
  const href = safeBack(text(form, 'href'))
  await run(href, null, async ({ db }) => {
    const name = text(form, 'name').slice(0, 60)
    if (!name) throw new MarketingError('Give the view a name.')
    await must(db.from('mkt_saved_views').insert({ name, href, area: href.split('?')[0].split('/')[2] ?? 'home' }), 'saved view')
    return { ok: `Saved as "${name}".` }
  })
}

export async function removeView(form: FormData) {
  await run(safeBack(text(form, 'back')), null, async ({ db }) => {
    await must(db.from('mkt_saved_views').delete().eq('id', text(form, 'id')), 'saved view')
  })
}

export async function markNotificationsRead(form: FormData) {
  await run(safeBack(text(form, 'back'), '/marketing/notifications'), null, async ({ db, session }) => {
    await must(db.from('mkt_notifications').update({ read_at: new Date().toISOString() }).eq('user_id', session.id).is('read_at', null).select(), 'notifications')
  })
}
