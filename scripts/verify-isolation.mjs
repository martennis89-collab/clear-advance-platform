/**
 * Proves tenant isolation is enforced by Postgres, not by our route guards.
 *
 *   node scripts/verify-isolation.mjs
 *
 * Creates two throwaway organisations with one user and one lead each, signs in
 * as user A through the ANON key (so RLS applies exactly as it does in a
 * browser), and asserts that A can see its own lead and nothing of B's. Cleans
 * up after itself whether it passes or fails.
 */
import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireEnv } from './env.mjs'

loadEnv()

const url = requireEnv('NEXT_PUBLIC_SUPABASE_URL')
const anonKey = requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY')
const admin = createClient(url, requireEnv('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
})

const stamp = Date.now()
const password = `verify-${stamp}-pw`
const created = { orgs: [], users: [] }
const results = []

function check(name, passed, detail = '') {
  results.push({ name, passed, detail })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

async function makeTenant(label) {
  const slug = `verify-${label}-${stamp}`
  const { data: org, error: orgError } = await admin
    .from('organizations')
    .insert({ client_type: 'lead_generation', locale: 'bg', default_phone_country: 'BG', timezone: 'Europe/Sofia', industry: 'dental', currency: 'EUR', slug, name: `Verify ${label}`, industry: 'dental' })
    .select('id')
    .single()
  if (orgError) throw new Error(`org ${label}: ${orgError.message}`)
  created.orgs.push(org.id)

  const email = `verify-${label}-${stamp}@example.test`
  const { data: user, error: userError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  })
  if (userError) throw new Error(`user ${label}: ${userError.message}`)
  created.users.push(user.user.id)

  const { error: memberError } = await admin
    .from('organization_members')
    .insert({ organization_id: org.id, user_id: user.user.id, role: 'owner' })
  if (memberError) throw new Error(`membership ${label}: ${memberError.message}`)

  const leadEventId = `verify-${label}-${stamp}-event`
  const { data: lead, error: leadError } = await admin
    .from('leads')
    .insert({
      organization_id: org.id,
      name: `Lead ${label}`,
      phone_e164: '+359888000000',
      consent_privacy: true,
      event_id: leadEventId,
    })
    .select('id')
    .single()
  if (leadError) throw new Error(`lead ${label}: ${leadError.message}`)

  const { data: appointment, error: apptError } = await admin
    .from('appointments')
    .insert({
      organization_id: org.id,
      lead_id: lead.id,
      scheduled_at: new Date(Date.now() + 86400000).toISOString(),
    })
    .select('id')
    .single()
  if (apptError) throw new Error(`appointment ${label}: ${apptError.message}`)

  return {
    orgId: org.id,
    slug,
    email,
    leadId: lead.id,
    leadEventId,
    appointmentId: appointment.id,
  }
}

async function cleanup() {
  for (const id of created.users) await admin.auth.admin.deleteUser(id)
  // Leads and memberships cascade from the organisation.
  for (const id of created.orgs) await admin.from('organizations').delete().eq('id', id)
}

try {
  const a = await makeTenant('a')
  const b = await makeTenant('b')

  const asA = createClient(url, anonKey, { auth: { persistSession: false } })
  const { error: signInError } = await asA.auth.signInWithPassword({
    email: a.email,
    password,
  })
  if (signInError) throw new Error(`sign in: ${signInError.message}`)

  const { data: visibleLeads } = await asA.from('leads').select('id, organization_id')
  const ids = (visibleLeads ?? []).map((row) => row.id)
  check("member of A sees its own lead", ids.includes(a.leadId))
  check("member of A cannot see B's lead", !ids.includes(b.leadId), `saw ${ids.length} lead(s)`)

  const { data: visibleOrgs } = await asA.from('organizations').select('id')
  const orgIds = (visibleOrgs ?? []).map((row) => row.id)
  check('member of A sees only organisation A', orgIds.length === 1 && orgIds[0] === a.orgId)

  const { data: keys } = await asA.from('api_keys').select('id')
  check('api_keys are invisible to any signed-in user', (keys ?? []).length === 0)

  const { error: insertError } = await asA
    .from('leads')
    .insert({
      organization_id: a.orgId,
      name: 'Injected',
      phone_e164: '+359888000001',
      consent_privacy: true,
    })
  check('a signed-in user cannot insert a lead', Boolean(insertError), insertError?.code ?? '')

  const { data: visibleAppointments } = await asA.from('appointments').select('id')
  const apptIds = (visibleAppointments ?? []).map((row) => row.id)
  check('member of A sees its own appointment', apptIds.includes(a.appointmentId))
  check(
    "member of A cannot see B's appointment",
    !apptIds.includes(b.appointmentId),
    `saw ${apptIds.length} appointment(s)`,
  )

  const { data: visibleHistory } = await asA
    .from('lead_status_history')
    .select('id, lead_id')
  const historyLeadIds = new Set((visibleHistory ?? []).map((row) => row.lead_id))
  check('member of A sees its own status history', historyLeadIds.has(a.leadId))
  check("member of A cannot see B's status history", !historyLeadIds.has(b.leadId))

  const { data: bookedLead } = await asA
    .from('leads')
    .select('status')
    .eq('id', a.leadId)
    .single()
  check(
    'a scheduled appointment atomically advances its lead to booked',
    bookedLead?.status === 'booked',
    bookedLead?.status ?? 'missing',
  )

  const { error: attendError } = await asA
    .from('appointments')
    .update({ status: 'attended' })
    .eq('id', a.appointmentId)
  check('an operator can mark its appointment attended', !attendError, attendError?.code ?? '')

  const { data: attendedLead } = await asA
    .from('leads')
    .select('status')
    .eq('id', a.leadId)
    .single()
  check(
    'an attended appointment atomically advances its lead to attended',
    attendedLead?.status === 'attended',
    attendedLead?.status ?? 'missing',
  )

  const { error: crossOrgAppointmentError } = await asA.from('appointments').insert({
    organization_id: a.orgId,
    lead_id: b.leadId,
    scheduled_at: new Date(Date.now() + 172800000).toISOString(),
  })
  check(
    "an appointment cannot pair organisation A with B's lead",
    Boolean(crossOrgAppointmentError),
    crossOrgAppointmentError?.code ?? '',
  )

  const { error: historyInsertError } = await asA.from('lead_status_history').insert({
    organization_id: a.orgId,
    lead_id: a.leadId,
    from_status: 'new',
    to_status: 'won',
  })
  check(
    'nobody can author a status transition by hand',
    Boolean(historyInsertError),
    historyInsertError?.code ?? '',
  )

  const { data: bSale, error: bSaleError } = await admin
    .from('sales')
    .insert({
      organization_id: b.orgId,
      lead_id: b.leadId,
      amount_minor: 400000,
      currency: 'EUR',
    })
    .select('id')
    .single()
  if (bSaleError) throw new Error(`sale b: ${bSaleError.message}`)

  const { error: saleError } = await asA.from('sales').insert({
    organization_id: a.orgId,
    lead_id: a.leadId,
    amount_minor: 400000,
    currency: 'EUR',
  })
  check('an operator can record a sale', !saleError, saleError?.code ?? '')

  const { data: wonLead } = await asA
    .from('leads')
    .select('status')
    .eq('id', a.leadId)
    .single()
  check(
    'a recorded sale atomically advances its lead to won',
    wonLead?.status === 'won',
    wonLead?.status ?? 'missing',
  )

  const { data: visibleSales } = await asA.from('sales').select('id')
  const saleIds = (visibleSales ?? []).map((row) => row.id)
  check("member of A cannot see B's revenue", !saleIds.includes(bSale.id), `saw ${saleIds.length} sale(s)`)

  const { error: crossOrgSaleError } = await asA.from('sales').insert({
    organization_id: a.orgId,
    lead_id: b.leadId,
    amount_minor: 100000,
    currency: 'EUR',
  })
  check(
    "a sale cannot pair organisation A with B's lead",
    Boolean(crossOrgSaleError),
    crossOrgSaleError?.code ?? '',
  )

  const { error: negativeSaleError } = await asA.from('sales').insert({
    organization_id: a.orgId,
    lead_id: a.leadId,
    amount_minor: -100,
    currency: 'EUR',
  })
  check(
    'a negative conversion value is rejected',
    Boolean(negativeSaleError),
    negativeSaleError?.code ?? '',
  )

  const { data: visibleEvents } = await asA
    .from('tracking_events')
    .select('id, lead_id, event_name, value_minor, event_id')
  const eventLeadIds = new Set((visibleEvents ?? []).map((row) => row.lead_id))
  check('member of A sees its own conversion events', eventLeadIds.has(a.leadId))
  check("member of A cannot see B's conversion events", !eventLeadIds.has(b.leadId))

  const ownEvents = (visibleEvents ?? []).filter((row) => row.lead_id === a.leadId)
  const names = ownEvents.map((row) => row.event_name)
  check(
    'the pipeline emitted the events it should have',
    ['lead_created', 'appointment_booked', 'appointment_attended', 'sale'].every((name) =>
      names.includes(name),
    ),
    names.join(', '),
  )
  check(
    'the sale event carries its conversion value',
    ownEvents.find((row) => row.event_name === 'sale')?.value_minor === 400000,
  )
  check(
    'lead_created reuses the landing page event id for pixel deduplication',
    ownEvents.find((row) => row.event_name === 'lead_created')?.event_id ===
      a.leadEventId,
  )

  // Even service-role code must not be able to point A's event at B's
  // destination. RLS cannot protect against a privileged application bug;
  // this assertion proves the composite database constraint does.
  const ownLeadEvent = ownEvents.find((row) => row.event_name === 'lead_created')
  const { error: crossTenantDeliveryError } = await admin
    .from('event_deliveries')
    .update({ organization_id: b.orgId })
    .eq('tracking_event_id', ownLeadEvent.id)
  check(
    "even the service role cannot route A's event through B's destination",
    crossTenantDeliveryError?.code === '23503',
    crossTenantDeliveryError?.code ?? 'unexpectedly allowed',
  )

  const { error: eventInsertError } = await asA.from('tracking_events').insert({
    organization_id: a.orgId,
    lead_id: a.leadId,
    event_name: 'sale',
    occurred_at: new Date().toISOString(),
    value_minor: 9900000,
    currency: 'EUR',
    event_id: `forged-${stamp}`,
  })
  check(
    'nobody can inject a conversion event',
    Boolean(eventInsertError),
    eventInsertError?.code ?? '',
  )

  const { data: eventUpdateRows, error: eventUpdateError } = await asA
    .from('tracking_events')
    .update({ value_minor: 9900000 })
    .eq('lead_id', a.leadId)
    .select('id')
  check(
    'the event stream is append-only',
    Boolean(eventUpdateError) || (eventUpdateRows ?? []).length === 0,
    eventUpdateError?.code ?? `${eventUpdateRows?.length ?? 0} rows`,
  )

  const { error: viewerRoleError } = await admin
    .from('organization_members')
    .update({ role: 'viewer' })
    .eq('organization_id', a.orgId)
    .eq('user_id', created.users[0])
  if (viewerRoleError) throw new Error(`viewer role: ${viewerRoleError.message}`)

  const { data: viewerLeadRows, error: viewerLeadError } = await asA
    .from('leads')
    .update({ status: 'won' })
    .eq('id', a.leadId)
    .select('id')
  check(
    'a viewer cannot update a lead',
    Boolean(viewerLeadError) || (viewerLeadRows ?? []).length === 0,
    viewerLeadError?.code ?? `${viewerLeadRows?.length ?? 0} rows`,
  )

  const { data: viewerAppointmentRows, error: viewerAppointmentError } = await asA
    .from('appointments')
    .update({ status: 'cancelled' })
    .eq('id', a.appointmentId)
    .select('id')
  check(
    'a viewer cannot update an appointment',
    Boolean(viewerAppointmentError) || (viewerAppointmentRows ?? []).length === 0,
    viewerAppointmentError?.code ?? `${viewerAppointmentRows?.length ?? 0} rows`,
  )

  const { error: viewerAppointmentInsertError } = await asA.from('appointments').insert({
    organization_id: a.orgId,
    lead_id: a.leadId,
    scheduled_at: new Date(Date.now() + 259200000).toISOString(),
  })
  check(
    'a viewer cannot create an appointment',
    Boolean(viewerAppointmentInsertError),
    viewerAppointmentInsertError?.code ?? '',
  )

  const { error: viewerSaleInsertError } = await asA.from('sales').insert({
    organization_id: a.orgId,
    lead_id: a.leadId,
    amount_minor: 250000,
    currency: 'EUR',
  })
  check(
    'a viewer cannot record revenue',
    Boolean(viewerSaleInsertError),
    viewerSaleInsertError?.code ?? '',
  )

  // ------------------------------------------------ monthly reporting (0032)
  const spendRow = (org, campaign) => ({
    organization_id: org,
    ad_account_id: 'act_100000',
    spend_date: '2026-10-05',
    campaign_id: campaign,
    campaign_name: `Verify ${campaign}`,
    spend_minor: 1000,
    currency: 'EUR',
  })
  const { error: spendSeedError } = await admin.from('ad_spend_daily').insert([spendRow(a.orgId, 'a'), spendRow(b.orgId, 'b')])
  if (spendSeedError) throw new Error(`spend seed: ${spendSeedError.message}`)
  await admin.from('ad_spend_syncs').insert({ organization_id: b.orgId, ad_account_id: 'act_100000', status: 'ok' })
  await admin.from('report_sends').insert({ organization_id: b.orgId, report_month: '2026-10-01', recipient: 'b@example.test' })

  const { data: visibleSpend } = await asA.from('ad_spend_daily').select('organization_id')
  check(
    "member of A sees its own spend and none of B's",
    (visibleSpend ?? []).length === 1 && visibleSpend[0].organization_id === a.orgId,
    `saw ${visibleSpend?.length ?? 0} row(s)`,
  )
  const { data: visibleSyncs } = await asA.from('ad_spend_syncs').select('id').eq('organization_id', b.orgId)
  check("member of A cannot see B's spend syncs", (visibleSyncs ?? []).length === 0)
  const { data: visibleSends } = await asA.from('report_sends').select('organization_id').eq('organization_id', b.orgId)
  check("member of A cannot see B's report sends", (visibleSends ?? []).length === 0)

  const { data: bSpend } = await asA.rpc('report_month_spend', { p_org: b.orgId, p_month: '2026-10-01' })
  check("member of A cannot read B's report spend through the function", (bSpend ?? []).length === 0)
  const { data: bCohort } = await asA.rpc('report_month_cohort', { p_org: b.orgId, p_month: '2026-10-01' })
  check("member of A cannot read B's report outcomes through the function", (bCohort ?? []).length === 0)

  const { error: spendWriteError } = await asA.from('ad_spend_daily').insert({ ...spendRow(a.orgId, 'forged'), spend_date: '2026-10-06' })
  check('a signed-in user cannot write spend', Boolean(spendWriteError), spendWriteError?.code ?? '')
  const { data: spendEdited } = await asA.from('ad_spend_daily').update({ spend_minor: 0 }).eq('organization_id', a.orgId).select('campaign_id')
  check('a signed-in user cannot edit spend', (spendEdited ?? []).length === 0)

  const anon = createClient(url, anonKey, { auth: { persistSession: false } })
  const { data: anonLeads } = await anon.from('leads').select('id')
  check('a signed-out visitor sees no leads', (anonLeads ?? []).length === 0)
  const { data: anonSpend } = await anon.from('ad_spend_daily').select('campaign_id')
  check('a signed-out visitor sees no spend', (anonSpend ?? []).length === 0)
} catch (err) {
  check('setup', false, err.message)
} finally {
  await cleanup()
}

const failed = results.filter((r) => !r.passed)
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`)
process.exit(failed.length === 0 ? 0 : 1)
