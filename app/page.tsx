import { redirect } from 'next/navigation'
import { getSessionUser, landingPathFor } from '@/lib/auth'

export const dynamic = 'force-dynamic'

export default async function RootPage() {
  const session = await getSessionUser()
  if (!session) redirect('/login')
  redirect(await landingPathFor(session))
}
