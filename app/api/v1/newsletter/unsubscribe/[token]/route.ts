import { NextResponse, type NextRequest } from 'next/server'
import { unsubscribeByToken } from '@/lib/newsletter/dispatch'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * One-click unsubscribe (RFC 8058): the address a mail program posts to when
 * the reader presses its own "unsubscribe" button. POST only - a GET, which is
 * what a link scanner sends, does nothing here.
 *
 * The answer is the same whether or not the token matched, so this confirms
 * nothing about who is on any list.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  try {
    await unsubscribeByToken(createSupabaseAdminClient(), token, new Date().toISOString())
  } catch (err) {
    console.error('[newsletter] one-click unsubscribe failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: false }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
