import { EVIDENCE_CLASSES, type EvidenceClass } from '@/lib/marketing/types'
import { Tag, type Tone } from './ui'

/**
 * What kind of claim a knowledge item is. The classes are easy to blur - an
 * expert's opinion reads much like a platform rule once it is written down -
 * so each tag leads with a one-word kind as well as a colour, and the legend
 * says in a sentence what the class may and may not be used to justify.
 */

const CLASS: Record<EvidenceClass, { kind: string; tone: Tone; meaning: string }> = {
  platform_requirement: { kind: 'Requirement', tone: 'stop', meaning: 'The platform enforces it. Verified against the platform itself; breaking it gets an ad rejected or an account restricted.' },
  official_documentation: { kind: 'Docs', tone: 'info', meaning: 'Published by the platform. Authoritative about how the platform says it works; guidance in it is not always a requirement.' },
  external_expert: { kind: 'Opinion', tone: 'wait', meaning: 'A recommendation from someone outside the agency. An informed opinion, never a platform rule, and untested by us until a finding says otherwise.' },
  operating_rule: { kind: 'Our rule', tone: 'good', meaning: 'How ClearAdvance has decided to work. Binding on us because we chose it, not because a platform requires it.' },
  internal_hypothesis: { kind: 'Hypothesis', tone: 'quiet', meaning: 'Something we believe and have not tested. Use it to plan a test, not to justify a decision.' },
  client_observation: { kind: 'One client', tone: 'quiet', meaning: 'Seen at one clinic. It may not hold anywhere else.' },
  validated_finding: { kind: 'Validated', tone: 'good', meaning: 'Reviewed and approved from our own experiments. It cites the experiment and its limitations.' },
}

export function EvidenceClassTag({ value }: { value: string }) {
  const c = CLASS[value as EvidenceClass]
  if (!c) return <Tag>{value}</Tag>
  return <Tag tone={c.tone} title={c.meaning}><strong className="font-semibold">{c.kind}</strong> · {EVIDENCE_CLASSES[value as EvidenceClass]}</Tag>
}

export function EvidenceClassLegend() {
  return (
    <details className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] text-sm">
      <summary className="cursor-pointer px-4 py-2.5 text-xs font-medium text-[var(--color-muted)]">What the evidence classes mean</summary>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 border-t border-[var(--color-line)] p-4 md:grid-cols-2">
        {(Object.keys(CLASS) as EvidenceClass[]).map((key) => (
          <div key={key} className="flex flex-col items-start gap-1">
            <dt><EvidenceClassTag value={key} /></dt>
            <dd className="text-xs leading-5 text-[var(--color-muted)]">{CLASS[key].meaning}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

const CONFIDENCE_TONE: Record<string, Tone> = { low: 'quiet', medium: 'info', high: 'good' }
export function ConfidenceTag({ value }: { value: string }) {
  return <Tag tone={CONFIDENCE_TONE[value] ?? 'quiet'} title="Confidence">{value.charAt(0).toUpperCase() + value.slice(1)} confidence</Tag>
}

/** 'copy_framework' -> 'Copy framework'. */
export const humanise = (s: string): string => {
  const t = s.replaceAll('_', ' ')
  return t.charAt(0).toUpperCase() + t.slice(1)
}
