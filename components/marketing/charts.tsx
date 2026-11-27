import type { ReactNode } from 'react'

/**
 * Small charts drawn on the server as inline SVG. No library, no script, no
 * animation, no gradients. Each chart has a title and an aria-label, prints
 * its smallest and largest values, says what basis its dates are on in the
 * caption, and carries the same figures as a table in a <details> for anyone
 * who cannot or would rather not read a picture. With nothing to draw it says
 * so instead of drawing an empty frame.
 *
 * Colours are the application's own variables; a second series is told apart
 * by a dashed line or a lighter fill as well as by colour.
 */

const W = 600
const PAD = { left: 52, right: 12, top: 14, bottom: 26 }
const COLORS = ['var(--color-accent)', 'var(--color-ink)', 'var(--color-muted)']
const DASH = ['', '5 3', '2 3']

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'chart'
const shortDay = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

function Frame({ title, caption, id, children, table }: { title: string; caption: ReactNode; id: string; children: ReactNode; table: ReactNode }) {
  return (
    <figure className="flex min-w-0 flex-col gap-1.5" aria-labelledby={`${id}-t`}>
      <h3 id={`${id}-t`} className="text-sm font-medium">{title}</h3>
      {children}
      <figcaption className="text-xs leading-5 text-[var(--color-muted)]">{caption}</figcaption>
      <details className="text-xs">
        <summary className="cursor-pointer text-[var(--color-muted)]">Figures as a table</summary>
        <div className="mt-1 max-h-72 overflow-auto rounded border border-[var(--color-line)]">{table}</div>
      </details>
    </figure>
  )
}

const NotEnough = ({ children }: { children?: ReactNode }) => (
  <p className="rounded border border-dashed border-[var(--color-line)] px-3 py-6 text-center text-xs text-[var(--color-muted)]">{children ?? 'Not enough data to draw.'}</p>
)

function DataTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <table className="w-full border-collapse">
      <thead><tr>{head.map((h) => <th key={h} scope="col" className="border-b border-[var(--color-line)] px-2 py-1 text-left font-medium text-[var(--color-muted)]">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="border-b border-[var(--color-line)] px-2 py-1 tabular-nums">{c}</td>)}</tr>)}</tbody>
    </table>
  )
}

// -------------------------------------------------------------------- line
export interface LineSeries { name: string; points: { x: string; y: number | null }[] }

/** Values over time. A null point is a gap in the line, never a drop to zero. */
export function LineChart({ title, caption, series, format, empty }: { title: string; caption: ReactNode; series: LineSeries[]; format: (v: number) => string; empty?: string }) {
  const id = `ch-${slug(title)}`
  const xs = series[0]?.points.map((p) => p.x) ?? []
  const values = series.flatMap((s) => s.points.map((p) => p.y)).filter((v): v is number => v !== null)
  const table = (
    <DataTable head={['Day', ...series.map((s) => s.name)]} rows={xs.map((x, i) => [shortDay(x), ...series.map((s) => (s.points[i]?.y === null || s.points[i]?.y === undefined ? 'no data' : format(s.points[i].y!)))])} />
  )
  if (!values.length || xs.length < 2) return <Frame title={title} caption={caption} id={id} table={table}><NotEnough>{empty}</NotEnough></Frame>
  const H = 170
  const max = Math.max(...values)
  const min = Math.min(...values)
  const top = max > 0 ? max : 1
  const x = (i: number) => PAD.left + (i * (W - PAD.left - PAD.right)) / Math.max(1, xs.length - 1)
  const y = (v: number) => H - PAD.bottom - (v / top) * (H - PAD.top - PAD.bottom)
  const label = `${title}. ${series.map((s) => `${s.name}: from ${format(min)} to ${format(max)}`).join('; ')}, ${shortDay(xs[0])} to ${shortDay(xs.at(-1)!)}.`
  return (
    <Frame title={title} caption={caption} id={id} table={table}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="h-auto w-full" preserveAspectRatio="xMidYMid meet">
        <title>{label}</title>
        <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} stroke="var(--color-line)" />
        <line x1={PAD.left} x2={W - PAD.right} y1={y(top)} y2={y(top)} stroke="var(--color-line)" strokeDasharray="2 4" />
        <text x={PAD.left - 6} y={y(top) + 4} textAnchor="end" fontSize="11" fill="var(--color-muted)">{format(max)}</text>
        <text x={PAD.left - 6} y={y(0) + 4} textAnchor="end" fontSize="11" fill="var(--color-muted)">{format(0)}</text>
        <text x={PAD.left} y={H - 8} fontSize="11" fill="var(--color-muted)">{shortDay(xs[0])}</text>
        <text x={W - PAD.right} y={H - 8} textAnchor="end" fontSize="11" fill="var(--color-muted)">{shortDay(xs.at(-1)!)}</text>
        {series.map((s, si) => {
          // Split at nulls so a missing day is a gap.
          const runs: string[] = []
          let current: string[] = []
          s.points.forEach((p, i) => {
            if (p.y === null) { if (current.length) runs.push(current.join(' ')); current = [] }
            else current.push(`${current.length ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`)
          })
          if (current.length) runs.push(current.join(' '))
          return (
            <g key={s.name}>
              {runs.map((d, i) => <path key={i} d={d} fill="none" stroke={COLORS[si % 3]} strokeWidth="1.75" strokeDasharray={DASH[si % 3] || undefined} />)}
              {s.points.map((p, i) => (p.y === null ? null : (
                <circle key={i} cx={x(i)} cy={y(p.y)} r={xs.length > 45 ? 1.5 : 2.5} fill={COLORS[si % 3]}><title>{`${s.name}, ${shortDay(p.x)}: ${format(p.y)}`}</title></circle>
              )))}
            </g>
          )
        })}
      </svg>
      {series.length > 1 ? <Legend names={series.map((s) => s.name)} /> : null}
      <p className="text-[11px] text-[var(--color-muted)]">Smallest {format(min)} · largest {format(max)}</p>
    </Frame>
  )
}

function Legend({ names, muted }: { names: string[]; muted?: boolean }) {
  return (
    <ul className="flex flex-wrap gap-3 text-[11px] text-[var(--color-muted)]">
      {names.map((n, i) => (
        <li key={n} className="flex items-center gap-1">
          <svg width="18" height="8" aria-hidden="true"><line x1="0" x2="18" y1="4" y2="4" stroke={COLORS[i % 3]} strokeWidth={muted ? 6 : 2} strokeDasharray={muted ? undefined : DASH[i % 3] || undefined} opacity={muted && i ? 0.6 : 1} /></svg>
          {n}
        </li>
      ))}
    </ul>
  )
}

// ------------------------------------------------------------ grouped bars
export interface BarSeries { name: string; values: (number | null)[] }

/** Several series side by side per category. A null value is drawn as nothing and named "not shown" in the table. */
export function BarChart({ title, caption, categories, series, format, empty, nullLabel = 'not shown' }: {
  title: string; caption: ReactNode; categories: string[]; series: BarSeries[]; format: (v: number) => string; empty?: string; nullLabel?: string
}) {
  const id = `ch-${slug(title)}`
  const values = series.flatMap((s) => s.values).filter((v): v is number => v !== null)
  const table = <DataTable head={['', ...series.map((s) => s.name)]} rows={categories.map((c, i) => [c, ...series.map((s) => (s.values[i] === null ? nullLabel : format(s.values[i]!)))])} />
  if (!values.length) return <Frame title={title} caption={caption} id={id} table={table}><NotEnough>{empty}</NotEnough></Frame>
  const H = 180
  const max = Math.max(...values)
  const min = Math.min(...values)
  const top = max > 0 ? max : 1
  const band = (W - PAD.left - PAD.right) / Math.max(1, categories.length)
  const bar = Math.max(2, Math.min(28, (band * 0.8) / series.length))
  const y = (v: number) => H - PAD.bottom - (v / top) * (H - PAD.top - PAD.bottom)
  const step = Math.ceil(categories.length / 8)
  const label = `${title}. ${series.map((s) => s.name).join(', ')} for ${categories.length} ${categories.length === 1 ? 'group' : 'groups'}; smallest ${format(min)}, largest ${format(max)}.`
  return (
    <Frame title={title} caption={caption} id={id} table={table}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="h-auto w-full">
        <title>{label}</title>
        <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} stroke="var(--color-line)" />
        <line x1={PAD.left} x2={W - PAD.right} y1={y(top)} y2={y(top)} stroke="var(--color-line)" strokeDasharray="2 4" />
        <text x={PAD.left - 6} y={y(top) + 4} textAnchor="end" fontSize="11" fill="var(--color-muted)">{format(max)}</text>
        <text x={PAD.left - 6} y={y(0) + 4} textAnchor="end" fontSize="11" fill="var(--color-muted)">{format(0)}</text>
        {categories.map((c, ci) => {
          const x0 = PAD.left + ci * band + (band - bar * series.length) / 2
          return (
            <g key={c}>
              {series.map((s, si) => {
                const v = s.values[ci]
                if (v === null) return null
                return <rect key={s.name} x={x0 + si * bar} y={y(v)} width={bar - 1} height={Math.max(0, y(0) - y(v))} fill={COLORS[si % 3]} opacity={si ? 0.65 : 1}><title>{`${c}, ${s.name}: ${format(v)}`}</title></rect>
              })}
              {ci % step === 0 ? <text x={PAD.left + ci * band + band / 2} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--color-muted)">{c}</text> : null}
            </g>
          )
        })}
      </svg>
      {series.length > 1 ? <Legend names={series.map((s) => s.name)} muted /> : null}
      <p className="text-[11px] text-[var(--color-muted)]">Smallest {format(min)} · largest {format(max)}</p>
    </Frame>
  )
}

// ---------------------------------------------------------- horizontal bars
export interface HBar { label: string; value: number | null; note: string; muted?: boolean; mutedLabel?: string }

/** One bar per row, for comparing groups. A muted bar is drawn grey and labelled, so a small sample cannot pass for a result. */
export function HBarChart({ title, caption, rows, format, empty }: { title: string; caption: ReactNode; rows: HBar[]; format: (v: number) => string; empty?: string }) {
  const id = `ch-${slug(title)}`
  const values = rows.map((r) => r.value).filter((v): v is number => v !== null)
  const table = <DataTable head={['', 'Value', 'Based on']} rows={rows.map((r) => [r.label, r.value === null ? '—' : format(r.value), `${r.note}${r.muted ? ` · ${r.mutedLabel ?? 'too few to compare'}` : ''}`])} />
  if (!values.length) return <Frame title={title} caption={caption} id={id} table={table}><NotEnough>{empty}</NotEnough></Frame>
  const ROW = 22
  const LABEL = 150
  const H = rows.length * ROW + 8
  const max = Math.max(...values)
  const min = Math.min(...values)
  const top = max > 0 ? max : 1
  // Room after the longest bar for its value and note ("€107 · n = 7 · €750 spent · too few to compare"), which was cut off at 150.
  const width = (v: number) => (v / top) * (W - LABEL - 290)
  const label = `${title}. ${rows.length} rows; smallest ${format(min)}, largest ${format(max)}.`
  return (
    <Frame title={title} caption={caption} id={id} table={table}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="h-auto w-full">
        <title>{label}</title>
        {rows.map((r, i) => {
          const yy = 4 + i * ROW
          return (
            <g key={`${r.label}-${i}`}>
              <text x={LABEL - 6} y={yy + 14} textAnchor="end" fontSize="11" fill="var(--color-ink)">{r.label.length > 22 ? `${r.label.slice(0, 21)}…` : r.label}</text>
              {r.value === null ? (
                <text x={LABEL} y={yy + 14} fontSize="11" fill="var(--color-muted)">no figure · {r.note}</text>
              ) : (
                <>
                  <rect x={LABEL} y={yy + 3} width={Math.max(1, width(r.value))} height={ROW - 8} fill={r.muted ? 'var(--color-line)' : 'var(--color-accent)'}><title>{`${r.label}: ${format(r.value)} (${r.note})`}</title></rect>
                  <text x={LABEL + Math.max(1, width(r.value)) + 6} y={yy + 14} fontSize="11" fill="var(--color-muted)">{format(r.value)} · {r.note}{r.muted ? ` · ${r.mutedLabel ?? 'too few to compare'}` : ''}</text>
                </>
              )}
            </g>
          )
        })}
      </svg>
    </Frame>
  )
}

// ------------------------------------------------------------------ funnel
export interface FunnelStep { label: string; value: number; note: string }

/** A horizontal funnel: each stage's bar is its count against the first stage. */
export function FunnelChart({ title, caption, steps, empty }: { title: string; caption: ReactNode; steps: FunnelStep[]; empty?: string }) {
  const id = `ch-${slug(title)}`
  const first = steps[0]?.value ?? 0
  const table = <DataTable head={['Stage', 'Count', 'Share']} rows={steps.map((s) => [s.label, s.value, s.note])} />
  if (!first) return <Frame title={title} caption={caption} id={id} table={table}><NotEnough>{empty}</NotEnough></Frame>
  const ROW = 26
  const LABEL = 140
  const H = steps.length * ROW + 6
  const span = W - LABEL - 200
  const label = `${title}. ${steps.map((s) => `${s.label} ${s.value}`).join(', ')}.`
  return (
    <Frame title={title} caption={caption} id={id} table={table}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="h-auto w-full">
        <title>{label}</title>
        {steps.map((s, i) => {
          const w = Math.max(1, (s.value / first) * span)
          const yy = 3 + i * ROW
          return (
            <g key={s.label}>
              <text x={LABEL - 6} y={yy + 16} textAnchor="end" fontSize="11" fill="var(--color-ink)">{s.label}</text>
              <rect x={LABEL + (span - w) / 2} y={yy + 3} width={w} height={ROW - 8} fill="var(--color-accent)" opacity={1 - i * 0.1}><title>{`${s.label}: ${s.value} (${s.note})`}</title></rect>
              <text x={LABEL + span + 8} y={yy + 16} fontSize="11" fill="var(--color-muted)">{s.value} · {s.note}</text>
            </g>
          )
        })}
      </svg>
    </Frame>
  )
}
