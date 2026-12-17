import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/**
 * The Meta advertising standard has to reach every agent that works in this repo, not
 * only the ones that can see the owner's master folder. CLAUDE.md (Claude Code) and
 * AGENTS.md (Codex and others) each carry the same self-contained block. This keeps
 * them from drifting apart or losing the rules that matter.
 */
const START = '<!-- BEGIN:clearadvance-meta-standard -->'
const END = '<!-- END:clearadvance-meta-standard -->'

function block(file: string): string {
  const text = readFileSync(file, 'utf8')
  const start = text.indexOf(START)
  const end = text.indexOf(END)
  assert.ok(start >= 0 && end > start, `${file} carries the Meta standard block`)
  return text.slice(start, end + END.length)
}

test('CLAUDE.md and AGENTS.md carry the identical Meta standard block', () => {
  assert.equal(block('AGENTS.md'), block('CLAUDE.md'))
})

test('the block states the rules that must not depend on a file outside the repo', () => {
  const text = block('AGENTS.md')
  for (const phrase of [
    'materially different',
    'PURPOSEFUL ITERATION',
    'three distinct concepts',
    'attended consultations',
    'Instant Forms',
    'utm_content',
    'Nothing sensitive goes to Meta',
    'approved_events',
    'Pending approvals block publication',
    'not publishable',
    'Never launch, activate',
    'Forbidden until explicitly unlocked',
    'do not apply to them',
  ]) {
    assert.ok(text.includes(phrase) || text.toLowerCase().includes(phrase.toLowerCase()), `block mentions: ${phrase}`)
  }
})

test('AGENTS.md points agents at the in-repo project guide, and CLAUDE.md keeps its existing rules', () => {
  assert.match(readFileSync('AGENTS.md', 'utf8'), /Read `CLAUDE\.md` in this folder first/)
  const claude = readFileSync('CLAUDE.md', 'utf8')
  for (const kept of ['The non-negotiables', 'Forbidden until explicitly unlocked', 'nextjs-agent-rules', '`tracking_events` exists and is append-only']) {
    assert.ok(claude.includes(kept), `CLAUDE.md still contains: ${kept}`)
  }
})
