import { after } from 'next/server'
import { providerFromEnv } from '@/lib/assistant/engine'
import type { AssistantDeps } from '@/lib/assistant/http'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * The real dependencies, for the route files.
 *
 * The service-role client is used for the same reason the ingestion route uses
 * it: a visitor has no user session. Every query the assistant makes is scoped
 * by an organisation id read from the session row, never from the request.
 */
export function liveAssistantDeps(): AssistantDeps {
  return {
    admin: createSupabaseAdminClient(),
    provider: providerFromEnv(),
    afterResponse: (work) => after(work),
  }
}
