import type { NextRequest } from 'next/server'
import { handleConfig, handleOptions } from '@/lib/assistant/http'
import { liveAssistantDeps } from '@/lib/assistant/live'

/** See lib/assistant/http.ts - the logic and its safeguards live there. */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 40

export function OPTIONS(req: NextRequest) {
  return handleOptions(req)
}

export function GET(req: NextRequest) {
  return handleConfig(req, liveAssistantDeps())
}
