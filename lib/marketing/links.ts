/** Where a record of each kind lives, so search results, activity and tasks can all link to it the same way. */
export function hrefFor(kind: string, id: string, ref?: string | null): string {
  switch (kind) {
    case 'client': return `/marketing/clients/${ref ?? id}`
    case 'treatment': return `/marketing/playbooks/${ref ?? id}`
    case 'playbook': return `/marketing/playbooks/${ref ?? id}`
    case 'angle': return `/marketing/playbooks/${(ref ?? '').split('-')[0]}?tab=angles#${ref ?? id}`
    case 'concept': return `/marketing/playbooks/${(ref ?? '').split('-')[0]}/concepts/${id}`
    case 'hook': return `/marketing/playbooks/${(ref ?? '').split('-')[0]}?tab=angles#${ref ?? id}`
    case 'knowledge': return `/marketing/intelligence/${id}`
    case 'brief': return `/marketing/studio/${id}`
    case 'asset': return `/marketing/library/${id}`
    case 'campaign': return `/marketing/campaigns/${id}`
    case 'ad': return `/marketing/campaigns/${ref ?? id}`
    case 'experiment': return `/marketing/testing/${id}`
    case 'research': return `/marketing/research/${id}`
    case 'task': return `/marketing/tasks?task=${id}`
    case 'report': return `/marketing/reports/${id}`
    case 'learning': return `/marketing/learnings#${id}`
    case 'offer': return `/marketing/clients/${ref ?? ''}?tab=offers`
    case 'opportunity': return '/marketing#opportunities'
    default: return '/marketing'
  }
}
