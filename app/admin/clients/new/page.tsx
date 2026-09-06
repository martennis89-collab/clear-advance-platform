import Link from 'next/link'
import { ClientOnboardingForm } from '@/components/ClientOnboardingForm'

export const dynamic = 'force-dynamic'

export default function NewClientPage() {
  return (
    <div>
      <Link
        href="/admin"
        className="text-sm text-[var(--color-muted)] underline underline-offset-4"
      >
        ← Clients
      </Link>

      <h1 className="mt-4 text-xl font-semibold tracking-tight">Connect a client</h1>
      <p className="mt-1 max-w-2xl text-sm leading-6 text-[var(--color-muted)]">
        Choose the client’s business type and regional settings, then secure their
        Meta destination. Ecommerce clients connect a verified payment source;
        lead-generation clients receive a landing-page credential.
      </p>
      <ClientOnboardingForm />
    </div>
  )
}
