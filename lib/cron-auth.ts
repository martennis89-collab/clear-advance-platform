import { timingSafeEqual } from 'node:crypto'
import type { NextRequest } from 'next/server'

/** Verify a Vercel Cron bearer without leaking useful timing information. */
export function hasBearerSecret(req: NextRequest, expected: string | undefined): boolean {
  if (!expected) return false

  const header = req.headers.get('authorization') ?? ''
  const presented = /^Bearer\s+(.+)$/i.exec(header.trim())?.[1]?.trim()
  if (!presented) return false

  const actualBytes = Buffer.from(presented)
  const expectedBytes = Buffer.from(expected)
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes)
}
