import { after } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { receiveCommercePurchase } from '@/lib/commerce/receive'
export const runtime = 'nodejs'
export const maxDuration = 60
export async function POST(request: Request, { params }: { params: Promise<{ connection: string }> }) {
  const { connection } = await params
  return receiveCommercePurchase(request, connection, createSupabaseAdminClient(), after)
}
