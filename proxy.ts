import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

/**
 * Next 16 renamed Middleware to Proxy; the behaviour is unchanged.
 *
 * Its only job is to refresh the Supabase session cookie on each request, so a
 * Server Component never reads an expired token. Authorisation is not decided
 * here - see lib/auth.ts for the guards and the migrations for the RLS that
 * actually enforces isolation.
 */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request })

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anonKey) return response

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value)
        }
        response = NextResponse.next({ request })
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options)
        }
      },
    },
  })

  // Touching the user is what triggers the refresh-and-set-cookie path above.
  await supabase.auth.getUser()

  return response
}

export const config = {
  matcher: [
    // Everything except Next internals, static assets, and the ingestion API -
    // machine callers have no session to refresh.
    '/((?!_next/static|_next/image|favicon.ico|api/v1|api/health|.*\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
}
