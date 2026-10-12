/**
 * Rules for a user choosing their own password, kept free of I/O so they can be
 * tested directly. The Server Action in app/account/password/actions.ts is the
 * only caller that matters; the form repeats nothing, it only displays what this
 * returns.
 */

/** Long enough that a guessed password is not the weak point of a patient-data tool. */
export const MIN_PASSWORD_LENGTH = 12

/** bcrypt, which Supabase uses, silently ignores everything past 72 bytes. */
export const MAX_PASSWORD_BYTES = 72

export type PasswordProblem =
  | 'current_missing'
  | 'too_short'
  | 'too_long'
  | 'mismatch'
  | 'same_as_current'

export function checkNewPassword(input: {
  current: string
  next: string
  confirm: string
}): PasswordProblem | null {
  if (!input.current) return 'current_missing'
  if (input.next.length < MIN_PASSWORD_LENGTH) return 'too_short'
  if (new TextEncoder().encode(input.next).length > MAX_PASSWORD_BYTES) return 'too_long'
  if (input.next !== input.confirm) return 'mismatch'
  if (input.next === input.current) return 'same_as_current'
  return null
}

/**
 * Logins we generate are created with `must_change_password` set. It lives in
 * `app_metadata`, not `user_metadata`: the user can edit their own user_metadata
 * from the browser, but app_metadata is writable only with the service role, so
 * the flag cannot be cleared without actually changing the password.
 */
export function needsPasswordChange(appMetadata: unknown): boolean {
  return (
    typeof appMetadata === 'object' &&
    appMetadata !== null &&
    (appMetadata as Record<string, unknown>).must_change_password === true
  )
}
