'use server'

import { redirect } from 'next/navigation'
import { getSessionUser, landingPathFor } from '@/lib/auth'
import { createSupabaseServerClient } from '@/lib/supabase/server'

/** Only same-site paths, so `?next=` cannot be turned into an open redirect. */
function safeNext(value: FormDataEntryValue | null): string | null {
  const next = typeof value === 'string' ? value : ''
  if (!next.startsWith('/') || next.startsWith('//')) return null
  return next
}

export async function signIn(formData: FormData) {
  const email = String(formData.get('email') ?? '').trim()
  const password = String(formData.get('password') ?? '')
  const next = safeNext(formData.get('next'))

  const supabase = await createSupabaseServerClient()
  const { error } = await supabase.auth.signInWithPassword({ email, password })

  if (error) {
    // Deliberately one message for both "no such user" and "wrong password":
    // this login is not a way to discover who has an account.
    const params = new URLSearchParams({ error: '1' })
    if (next) params.set('next', next)
    redirect(`/login?${params.toString()}`)
  }

  if (next) redirect(next)

  const session = await getSessionUser()
  redirect(session ? await landingPathFor(session) : '/')
}

export async function signOut() {
  const supabase = await createSupabaseServerClient()
  await supabase.auth.signOut()
  redirect('/login')
}
