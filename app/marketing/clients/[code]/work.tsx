import Link from 'next/link'
import type { ReactNode } from 'react'
import { CODE, Empty, EvidenceTag, LINK, Panel, SourceTag, StatusTag, TABLE, TABLE_WRAP, TD, TH, fmtDate } from '@/components/marketing/ui'
import { hrefFor } from '@/lib/marketing/links'
import { list, type Db } from '@/lib/marketing/service'
import { FORMATS, type Asset, type Brief, type Campaign, type Client, type Experiment } from '@/lib/marketing/types'

const LIMIT = 50

function Section({ id, title, note, more, empty, count, children }: { id: string; title: string; note: string; more: [string, string]; empty: ReactNode; count: number; children: ReactNode }) {
  return (
    <Panel id={id} title={title} note={note} actions={<Link href={more[1]} className={LINK}>{more[0]}</Link>}>
      {count === 0 ? empty : <div className={TABLE_WRAP}><table className={TABLE}>{children}</table></div>}
      {count >= LIMIT ? <p className="mt-2 text-xs text-[var(--color-muted)]">Showing the newest {LIMIT}. The full list is in its own area.</p> : null}
    </Panel>
  )
}

/** This client's briefs, creatives, campaigns and experiments, newest first, each linking to its own page. */
export async function WorkTab({ db, client }: { db: Db; client: Client }) {
  const [briefs, assets, campaigns, experiments] = await Promise.all([
    list<Brief>(db.from('mkt_briefs').select('*').eq('client_id', client.id).order('updated_at', { ascending: false }).limit(LIMIT), 'briefs'),
    list<Asset>(db.from('mkt_assets').select('*').eq('client_id', client.id).order('updated_at', { ascending: false }).limit(LIMIT), 'assets'),
    list<Campaign>(db.from('mkt_campaigns').select('*').eq('client_id', client.id).order('updated_at', { ascending: false }).limit(LIMIT), 'campaigns'),
    list<Experiment>(db.from('mkt_experiments').select('*').eq('client_id', client.id).order('updated_at', { ascending: false }).limit(LIMIT), 'experiments'),
  ])
  const q = `?client=${client.code}`

  return (
    <div className="flex flex-col gap-4">
      <Section
        id="briefs" title="Briefs" note="One execution of a concept for this client." count={briefs.length} more={['Creative studio', `/marketing/studio${q}`]}
        empty={<Empty action={<Link href={`/marketing/studio${q}`} className={LINK}>Create a brief</Link>}>No brief yet. A brief turns one concept into production instructions for this client.</Empty>}
      >
        <thead><tr><th className={TH}>Brief</th><th className={TH}>Format</th><th className={TH}>Status</th><th className={`${TH} text-right`}>Version</th><th className={TH}>Updated</th></tr></thead>
        <tbody>
          {briefs.map((b) => (
            <tr key={b.id}>
              <td className={TD}><Link href={hrefFor('brief', b.id)} className={LINK}>{b.title}</Link><div className="mt-0.5"><span className={CODE}>{b.code}</span></div></td>
              <td className={TD}>{FORMATS[b.format]?.label ?? b.format}</td>
              <td className={TD}><StatusTag status={b.status} /></td>
              <td className={`${TD} text-right tabular-nums`}>v{b.version}</td>
              <td className={`${TD} whitespace-nowrap`}>{fmtDate(b.updated_at)}</td>
            </tr>
          ))}
        </tbody>
      </Section>

      <Section
        id="assets" title="Creatives" note="Files made for this client." count={assets.length} more={['Creative library', `/marketing/library${q}`]}
        empty={<Empty action={<Link href={`/marketing/library${q}`} className={LINK}>Open the creative library</Link>}>No creative yet. Creatives are recorded in the library, usually against a brief.</Empty>}
      >
        <thead><tr><th className={TH}>Creative</th><th className={TH}>Kind</th><th className={TH}>Status</th><th className={`${TH} text-right`}>Version</th><th className={TH}>Updated</th></tr></thead>
        <tbody>
          {assets.map((a) => (
            <tr key={a.id}>
              <td className={TD}><Link href={hrefFor('asset', a.id)} className={LINK}>{a.title}</Link>{a.code ? <div className="mt-0.5"><span className={CODE}>{a.code}</span></div> : null}</td>
              <td className={TD}>{a.kind}{a.format ? ` · ${FORMATS[a.format]?.label ?? a.format}` : ''}</td>
              <td className={TD}><StatusTag status={a.status} /></td>
              <td className={`${TD} text-right tabular-nums`}>v{a.version}</td>
              <td className={`${TD} whitespace-nowrap`}>{fmtDate(a.updated_at)}</td>
            </tr>
          ))}
        </tbody>
      </Section>

      <Section
        id="campaigns" title="Campaigns" note="A campaign marked live is not proof its ads are delivering; that is recorded per ad." count={campaigns.length} more={['Campaigns', `/marketing/campaigns${q}`]}
        empty={<Empty action={<Link href={`/marketing/campaigns${q}`} className={LINK}>Open campaigns</Link>}>No campaign yet. Campaigns are planned here or created when a performance file is imported.</Empty>}
      >
        <thead><tr><th className={TH}>Campaign</th><th className={TH}>Platform</th><th className={TH}>Status</th><th className={TH}>Record source</th><th className={TH}>Launch</th></tr></thead>
        <tbody>
          {campaigns.map((c) => (
            <tr key={c.id}>
              <td className={TD}><Link href={hrefFor('campaign', c.id)} className={LINK}>{c.name}</Link></td>
              <td className={TD}>{c.platform}</td>
              <td className={TD}><StatusTag status={c.status} /></td>
              <td className={TD}><SourceTag source={c.data_source} /></td>
              <td className={`${TD} whitespace-nowrap`}>{fmtDate(c.launch_date)}</td>
            </tr>
          ))}
        </tbody>
      </Section>

      <Section
        id="experiments" title="Experiments" note="Observational experiments compare what the platform chose to deliver; only controlled ones are split tests." count={experiments.length} more={['Testing lab', `/marketing/testing${q}`]}
        empty={<Empty action={<Link href={`/marketing/testing${q}`} className={LINK}>Open the testing lab</Link>}>No experiment yet. An experiment states a hypothesis and a decision rule before the figures arrive.</Empty>}
      >
        <thead><tr><th className={TH}>Experiment</th><th className={TH}>Category</th><th className={TH}>Design</th><th className={TH}>Status</th><th className={TH}>Evidence</th><th className={TH}>Review</th></tr></thead>
        <tbody>
          {experiments.map((e) => (
            <tr key={e.id}>
              <td className={TD}><Link href={hrefFor('experiment', e.id)} className={LINK}>{e.title}</Link></td>
              <td className={TD}>{e.category.replaceAll('_', ' ')}</td>
              <td className={TD}>{e.design === 'controlled' ? 'Controlled' : 'Observational'}</td>
              <td className={TD}><StatusTag status={e.status} /></td>
              <td className={TD}>{e.evidence_status ? <EvidenceTag status={e.evidence_status} /> : <span className="text-[var(--color-muted)]">Not evaluated</span>}</td>
              <td className={`${TD} whitespace-nowrap`}>{fmtDate(e.review_date)}</td>
            </tr>
          ))}
        </tbody>
      </Section>
    </div>
  )
}
