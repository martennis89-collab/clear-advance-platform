/**
 * Fixed-window rate limiter.
 *
 * In-memory and therefore PER SERVER INSTANCE: on Vercel each lambda keeps its
 * own counters, so the real limit is roughly this multiplied by the number of
 * warm instances. That is fine as a spam brake at one clinic's traffic. When it
 * stops being fine, move the counter into Postgres or Upstash - the call sites
 * do not need to change.
 */

interface Window {
  count: number
  resetAt: number
}

const windows = new Map<string, Window>()

export interface RateLimitResult {
  allowed: boolean
  retryAfterSeconds: number
}

export function rateLimit(key: string, limit: number, windowSeconds: number): RateLimitResult {
  const now = Date.now()
  const existing = windows.get(key)

  if (!existing || existing.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + windowSeconds * 1000 })
    sweep(now)
    return { allowed: true, retryAfterSeconds: 0 }
  }

  existing.count += 1
  if (existing.count > limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    }
  }
  return { allowed: true, retryAfterSeconds: 0 }
}

/** Drop expired windows occasionally so the map cannot grow without bound. */
function sweep(now: number): void {
  if (windows.size < 1000) return
  for (const [key, window] of windows) {
    if (window.resetAt <= now) windows.delete(key)
  }
}

/** Left-most entry of X-Forwarded-For is the original client. */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')
  if (forwarded) return forwarded.split(',')[0].trim()
  return headers.get('x-real-ip') ?? 'unknown'
}
