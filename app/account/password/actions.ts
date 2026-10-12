'use server'

import { redirect } from 'next/navigation'
import { getSessionUser, landingPathFor } from '@/lib/auth'
import { checkNewPassword, type PasswordProblem } from '@/lib/password'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export interface ChangePasswordState {
  error?: PasswordProblem | 'wrong_current' | 'weak' | 'failed'
}

/**
 * A signed-in user choosing their own password.
 *
 * It runs as the user, not as an operator: the current password is checked first
 * so a session cookie left on a shared computer is not enough to take the account
 * over, and the new one is written with the user's own session.
 */
export async function changePassword(
  _previous: ChangePasswordState | null,
  formData: FormData,
): Promise<ChangePasswordState> {
  const session = await getSessionUser()
  if (!session?.email) redirect('/login?next=/account/password')

  const current = String(formData.get('current') ?? '')
  const next = String(formData.get('next') ?? '')
  const confirm = String(formData.get('confirm') ?? '')

  const problem = checkNewPassword({ current, next, confirm })
  if (problem) return { error: problem }

  const supabase = await createSupabaseServerClient()

  const { error: verifyError } = await supabase.auth.signInWithPassword({
    email: session.email,
    password: current,
  })
  if (verifyError) return { error: 'wrong_current' }

  const { error: updateError } = await supabase.auth.updateUser({ password: next })
  if (updateError) {
    if (updateError.code === 'same_password') return { error: 'same_as_current' }
    if (updateError.code === 'weak_password') return { error: 'weak' }
    return { error: 'failed' }
  }

  if (session.mustChangePassword) {
    // app_metadata is writable only with the service role, which is exactly why
    // the first-login flag lives there: it cannot be cleared by anything short of
    // having changed the password. Log the user id, never the address.
    const admin = createSupabaseAdminClient()
    const { error: flagError } = await admin.auth.admin.updateUserById(session.id, {
      app_metadata: { must_change_password: false },
    })
    if (flagError) {
      console.error('[account] password changed but first-login flag not cleared', {
        user: session.id,
      })
      return { error: 'failed' }
    }
  }

  const refreshed = await getSessionUser()
  redirect(refreshed ? await landingPathFor(refreshed) : '/login')
}
