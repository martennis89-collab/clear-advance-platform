import { NextResponse, type NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { BRIEF_SECTIONS } from '@/lib/marketing/brief'
import { log } from '@/lib/marketing/service'
import type { Brief } from '@/lib/marketing/types'

export const dynamic = 'force-dynamic'

/**
 * The brief and its production prompt as a file to hand to someone outside
 * the application. Read as the signed-in person under row level security; a
 * caller who is not marketing staff gets a 404 and no hint that a brief exists.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const context = await getMarketingContext()
  if (typeof context === 'string') return new NextResponse(null, { status: 404 })
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse(null, { status: 404 })
  const { data } = await context.db.from('mkt_briefs').select('*').eq('id', id).maybeSingle()
  const brief = data as Brief | null
  if (!brief) return new NextResponse(null, { status: 404 })

  const md = request.nextUrl.searchParams.get('format') !== 'txt'
  const sections = BRIEF_SECTIONS.filter(([key]) => brief.content[key]?.trim())
  const body = md
    ? [
        `# Creative brief ${brief.code}`,
        `Version ${brief.version} · ${brief.status.replaceAll('_', ' ')}${brief.status === 'approved' ? '' : ' (not approved)'} · exported ${new Date().toISOString().slice(0, 10)}`,
        ...sections.map(([key, label]) => `## ${label}\n\n${brief.content[key].trim()}`),
        '---',
        '# Production prompt',
        // The prompt has its own headings; fenced, they stay the prompt's and not this document's.
        '````text\n' + brief.prompt + '\n````',
      ].join('\n\n') + '\n'
    : [
        `CREATIVE BRIEF ${brief.code}`,
        `Version ${brief.version} - ${brief.status.replaceAll('_', ' ')}${brief.status === 'approved' ? '' : ' (not approved)'} - exported ${new Date().toISOString().slice(0, 10)}`,
        ...sections.map(([key, label]) => `${label.toUpperCase()}\n${brief.content[key].trim()}`),
        '='.repeat(60),
        'PRODUCTION PROMPT',
        brief.prompt,
      ].join('\n\n') + '\n'

  // A reviewer may download; the audit table only takes rows from people who can write.
  if (context.can('write')) await log(context.db, 'brief.exported', { type: 'brief', id: brief.id, clientId: brief.client_id }, { version: brief.version, format: md ? 'md' : 'txt' })

  const filename = `${brief.code.replace(/[^A-Za-z0-9_-]/g, '')}_v${brief.version}.${md ? 'md' : 'txt'}`
  return new NextResponse(body, {
    headers: {
      'Content-Type': `${md ? 'text/markdown' : 'text/plain'}; charset=utf-8`,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
