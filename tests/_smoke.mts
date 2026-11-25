import { database, user, rows } from './followup-harness.mts'
import { library, mktClient, as, staff } from './marketing-harness.mts'
import { assignTreatment, createBrief } from '../lib/marketing/service.ts'
import { loadMatrix } from '../lib/marketing/matrix.ts'
const t0 = Date.now()
const db = await database()
console.log('db ms', Date.now() - t0)
const admin = await user(db, true)
const lib = await library(db, 'INV', admin)
console.log(lib)
const c = await mktClient(db)
const d = await staff(db, 'director')
const ct = await assignTreatment(as(db, d), c.id, lib.treatmentId, '2026-11-25')
console.log(ct)
const b = await createBrief(as(db, d), { clientId: c.id, clientTreatmentId: ct.id, conceptId: lib.concept['INV-A01-C01'], angleId: lib.angle['INV-A01'], hookId: lib.hook['INV-A01-C01/H01'], offerId: null, awareness: 2, format: 'static_4x5', cta: '', visualDirection: '', objective: 'Leads' })
console.log(b.code, b.playbook_version)
console.log(await rows(db, 'select awareness, requires from mkt_concepts limit 2'))
const m = await loadMatrix(as(db, d))
console.log(JSON.stringify(m.treatments[0].angles[0].concepts[0].cells))
console.log(await as(db, d).rpc('mkt_funnel', { p_org: crypto.randomUUID(), p_from: '2026-01-01', p_to: '2027-01-01' }))
console.log(await as(db, d).rpc('mkt_organizations', {}))
console.log('total ms', Date.now() - t0)
