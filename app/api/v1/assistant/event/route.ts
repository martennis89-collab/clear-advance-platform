import type { NextRequest } from 'next/server'
import { handleEvent, handleOptions } from '@/lib/assistant/http'
import { liveAssistantDeps } from '@/lib/assistant/live'

/** See lib/assistant/http.ts - the logic and its safeguards live there. */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

export function OPTIONS(req: NextRequest) {
  return handleOptions(req)
}

export function POST(req: NextRequest) {
  return handleEvent(req, liveAssistantDeps())
}
