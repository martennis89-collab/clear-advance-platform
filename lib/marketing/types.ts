/**
 * Row shapes and vocabularies for the Marketing OS. Kept in step with
 * supabase/migrations/0038_marketing_os.sql.
 *
 * The vocabulary matters more than the shapes. These seven words are different
 * things and the data model keeps them apart:
 *
 *   angle       the strategic reason a patient may engage
 *   concept     one specific creative idea expressing an angle
 *   hook        the opening message of a concept
 *   execution   a brief: one concept, hook, format and offer for one client
 *   asset       an image, video or other file
 *   ad          the published advertising entity that carries an asset
 *   experiment  the structured evaluation of one or more of the above
 */

export type MktRole = 'owner' | 'director' | 'strategist' | 'producer' | 'analyst' | 'assistant' | 'reviewer'
export type MktPermission = 'write' | 'approve' | 'publish_master' | 'admin'

export const ROLE_LABELS: Record<MktRole, string> = {
  owner: 'Agency owner',
  director: 'Marketing director',
  strategist: 'Marketing strategist',
  producer: 'Creative producer',
  analyst: 'Analyst',
  assistant: 'Agency assistant',
  reviewer: 'Read-only reviewer',
}

// ------------------------------------------------------------ three statuses
export const OPERATIONAL = [
  'not_planned', 'planned', 'brief_created', 'in_production', 'awaiting_review', 'approved',
  'ready_to_publish', 'published', 'active_delivery', 'paused', 'archived',
] as const
export type OperationalStatus = (typeof OPERATIONAL)[number]

export const EVIDENCE = [
  'untested', 'insufficient_data', 'inconclusive', 'promising', 'validated', 'unsuccessful', 'needs_retesting',
] as const
export type EvidenceStatus = (typeof EVIDENCE)[number]

export const APPLICABILITY = ['applicable', 'requires_review', 'not_applicable'] as const
export type Applicability = (typeof APPLICABILITY)[number]

export const OPERATIONAL_LABELS: Record<OperationalStatus, string> = {
  not_planned: 'Not planned',
  planned: 'Planned',
  brief_created: 'Brief created',
  in_production: 'In production',
  awaiting_review: 'Awaiting review',
  approved: 'Approved',
  ready_to_publish: 'Ready to publish',
  published: 'Published',
  active_delivery: 'Active delivery',
  paused: 'Paused',
  archived: 'Archived',
}
export const EVIDENCE_LABELS: Record<EvidenceStatus, string> = {
  untested: 'Untested',
  insufficient_data: 'Insufficient data',
  inconclusive: 'Inconclusive',
  promising: 'Promising',
  validated: 'Validated',
  unsuccessful: 'Unsuccessful',
  needs_retesting: 'Needs retesting',
}
export const APPLICABILITY_LABELS: Record<Applicability, string> = {
  applicable: 'Applicable',
  requires_review: 'Requires review',
  not_applicable: 'Not applicable',
}

export const AWARENESS: Record<number, string> = {
  1: 'Unaware',
  2: 'Problem aware',
  3: 'Solution aware',
  4: 'Product aware',
  5: 'Ready to act',
}

export const EVIDENCE_CLASSES = {
  platform_requirement: 'Verified platform requirement',
  official_documentation: 'Official platform documentation',
  external_expert: 'External expert recommendation',
  operating_rule: 'ClearAdvance operating rule',
  internal_hypothesis: 'Internal hypothesis',
  client_observation: 'Client-specific observation',
  validated_finding: 'Validated internal finding',
} as const
export type EvidenceClass = keyof typeof EVIDENCE_CLASSES

export const KNOWLEDGE_CATEGORIES = [
  'principle', 'advertising_rule', 'framework', 'awareness', 'offer', 'copy_framework', 'visual_strategy',
  'creative_format', 'production_standard', 'campaign_architecture', 'budget_rule', 'testing_methodology',
  'optimization_rule', 'reporting_standard', 'compliance_rule', 'competitor_research', 'learning', 'ai_instruction', 'sop',
  // The intelligence library (migration 0040).
  'brand_intelligence', 'audience_insight', 'campaign_research', 'creative_template', 'funnel_framework', 'metric_definition',
] as const
export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number]

export const FORMATS: Record<string, { label: string; token: string }> = {
  static_4x5: { label: 'Static image 4:5 (feed)', token: 'STATIC45' },
  static_1x1: { label: 'Static image 1:1', token: 'STATIC11' },
  video_9x16: { label: 'Vertical video 9:16', token: 'VIDEO916' },
  doctor_video: { label: 'Doctor-led video', token: 'DRVIDEO' },
  ugc_video: { label: 'UGC-style video', token: 'UGC' },
  educational_graphic: { label: 'Educational graphic', token: 'EDU' },
  product_visual: { label: 'Product visualisation', token: 'PRODUCT' },
  animated_type: { label: 'Animated typography', token: 'ANIMTYPE' },
  clinic_footage: { label: 'Authentic clinic footage', token: 'CLINIC' },
  lifestyle: { label: 'Lifestyle imagery', token: 'LIFESTYLE' },
  carousel: { label: 'Carousel', token: 'CAROUSEL' },
}

export const EXPERIMENT_CATEGORIES = [
  'concept', 'execution', 'offer', 'hook', 'format', 'landing_page', 'audience', 'cta', 'follow_up', 'booking', 'qualification',
] as const

// --------------------------------------------------------------------- rows
export interface Treatment { id: string; code: string; name: string; name_bg: string | null; kind: 'treatment' | 'b2b'; sort: number; archived: boolean }

export interface Knowledge {
  id: string; code: string; title: string; body: string; category: string; tags: string[]
  source: string | null; source_url: string | null; evidence_class: EvidenceClass; confidence: 'low' | 'medium' | 'high'
  treatments: string[]; markets: string[]; related: string[]; version: number
  status: 'draft' | 'in_review' | 'approved' | 'archived'; author: string | null; approved_by: string | null
  last_reviewed: string | null; created_at: string; updated_at: string
  /** Where the item comes from (migration 0040). Absent before that migration is applied. */
  provenance?: string | null
}

export interface Playbook {
  id: string; treatment_id: string; title: string; sections: Record<string, string>
  maturity: 'starter' | 'developed'; published_version: number; status: 'draft' | 'published' | 'archived'; updated_at: string
}

export interface PlaybookItem {
  id: string; playbook_id: string; kind: 'persona' | 'motivation' | 'objection' | 'offer_template' | 'format' | 'visual_direction'
  code: string; title: string; body: string; data: Record<string, unknown>; review_state: 'needs_review' | 'reviewed'; sort: number; archived: boolean
}

export interface Angle {
  id: string; playbook_id: string; code: string; short_code: string; title: string; motivation: string; description: string
  example_hook: string | null; restrictions: string | null; awareness: number[]; requires: string[]; priority: number
  review_state: 'needs_review' | 'reviewed'; archived: boolean
  /** Structured description (migration 0040): see AngleData in taxonomy.ts. */
  data?: Record<string, unknown> | null
}

export interface Concept {
  id: string; playbook_id: string; client_id: string | null; code: string; short_code: string; title: string; idea: string; visual: string
  formats: string[]; primary_text: string | null; headline: string | null; cta: string | null; restrictions: string | null
  hypothesis: string | null; landing: string | null; production: string | null
  personas: string[]; motivations: string[]; objections: string[]; awareness: number[]; requires: string[]
  origin: 'starter' | 'team' | 'research' | 'ai_draft' | 'import'; review_state: 'needs_review' | 'reviewed'; archived: boolean
  /** Creative-diversity classification and the concept this one reworks (migration 0040). */
  taxonomy?: Record<string, unknown> | null; iteration_of?: string | null
}

export interface ConceptAngle { concept_id: string; angle_id: string; is_primary: boolean }

export interface Hook {
  id: string; concept_id: string; short_code: string; text: string; language: string; awareness: number[]
  origin: Concept['origin']; review_state: 'needs_review' | 'reviewed'; archived: boolean
}

export interface Client {
  id: string; organization_id: string | null; code: string; name: string; kind: 'clinic' | 'internal'
  status: 'onboarding' | 'active' | 'paused' | 'archived'; profile: Record<string, string>; brand: Record<string, string>
  approved_claims: string; prohibited_claims: string; verified_facts: string[]
  monthly_budget: number | null; currency: string; retainer: number | null; fee_per_booking: number | null
  commercial_confirmed: boolean; meta_ad_account: string | null; meta_page_id: string | null; higgsfield_project_url: string | null
  owner_id: string | null; onboarding_step: number; created_at: string; updated_at: string
}

export interface ClientTreatment {
  id: string; client_id: string; treatment_id: string; playbook_id: string | null; playbook_version: number
  priority: number; status: 'planning' | 'active' | 'paused' | 'archived'; monthly_budget: number | null; objectives: string; landing_url: string | null
}

export interface Override {
  id: string; client_treatment_id: string; entity_type: 'angle' | 'concept' | 'hook' | 'item' | 'playbook'; entity_id: string
  applicability: Applicability | null; applicability_reason: string | null; fields: Record<string, string>
  manual_operational: OperationalStatus | null; manual_evidence: EvidenceStatus | null; manual_reason: string | null
  updated_by: string | null; updated_at: string
}

export interface Offer {
  id: string; client_id: string; treatment_id: string | null; template_code: string | null; title: string
  body: Record<string, string>; score: Record<string, number>; version: number
  status: 'draft' | 'in_review' | 'approved' | 'retired'; approved_by: string | null; created_at: string; updated_at: string
}

export interface Brief {
  id: string; client_id: string; client_treatment_id: string | null; angle_id: string | null; concept_id: string | null
  hook_id: string | null; offer_id: string | null; code: string; title: string; format: string
  content: Record<string, string>; prompt: string; prompt_code: string | null; prompt_version: number | null
  playbook_version: number | null; offer_version: number | null; version: number
  status: 'draft' | 'in_review' | 'approved' | 'archived'; approved_by: string | null; created_by: string | null; created_at: string; updated_at: string
}

export interface Asset {
  id: string; client_id: string | null; brief_id: string | null; angle_id: string | null; concept_id: string | null; hook_id: string | null
  treatment_id: string | null; kind: string; code: string | null; title: string; format: string | null
  storage_path: string | null; external_url: string | null; mime: string | null; bytes: number | null
  width: number | null; height: number | null; duration_s: number | null; sha256: string | null
  source: 'upload' | 'generated' | 'import' | 'external_link'; provider: string | null; model: string | null
  external_job_id: string | null; prompt: string | null; rights: string | null; rights_confirmed: boolean
  contains_patient: boolean; patient_consent_ref: string | null; compliance: Record<string, boolean>; review_note: string | null
  status: 'draft' | 'in_review' | 'revision_requested' | 'approved' | 'ready' | 'archived'; version: number; parent_id: string | null
  tags: string[]; favorite: boolean; approved_by: string | null; created_by: string | null; created_at: string; updated_at: string
}

export type DataSource = 'manual' | 'import' | 'sync'

export interface Campaign {
  id: string; client_id: string; client_treatment_id: string | null; name: string; platform: string; objective: string
  geo: string | null; eligibility: string | null; monthly_budget: number | null; daily_budget: number | null
  structure: Record<string, string>; landing_url: string | null; conversion_event: string | null; tracking_note: string | null
  risks: string | null; checklist: Record<string, boolean>; launch_date: string | null; review_date: string | null
  owner_id: string | null; status: CampaignStatus
  approved_by: string | null; external_id: string | null; data_source: DataSource; created_at: string; updated_at: string
  /** 'external': it was already running at the platform when an import or a sync first recorded it. */
  origin: 'internal' | 'external'
  /** A person has looked at an externally live campaign. Not approval. */
  review_status: 'not_reviewed' | 'reviewed'; reviewed_by: string | null; reviewed_at: string | null
  /** What the platform or the file said, as it said it. */
  external_status: string | null
  /** When an external campaign was taken into our approval workflow. */
  adopted_at: string | null
}

/** Our workflow for a campaign. Whether it is delivering is derived from its ads (status.ts campaignDelivery), never stored. */
export const CAMPAIGN_STATUSES = ['draft', 'awaiting_approval', 'approved', 'ready', 'published', 'paused', 'archived'] as const
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number]
export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  draft: 'Draft',
  awaiting_approval: 'Awaiting approval',
  approved: 'Approved',
  ready: 'Ready to publish',
  published: 'Published',
  paused: 'Paused',
  archived: 'Archived',
}

export interface Ad {
  id: string; client_id: string; campaign_id: string; adset_name: string | null; adset_external_id: string | null; name: string
  asset_id: string | null; brief_id: string | null; angle_id: string | null; concept_id: string | null; hook_id: string | null; offer_id: string | null
  external_id: string | null
  publication_status: 'not_published' | 'published' | 'paused' | 'archived' | 'unknown'
  delivery_status: 'unknown' | 'no_delivery' | 'delivering' | 'stopped'
  first_delivery_on: string | null; last_delivery_on: string | null; status_source: DataSource
  status_confirmed_by: string | null; status_confirmed_at: string | null; created_at: string; updated_at: string
  /** The exact asset version the ad carries, stamped by the database when the asset is linked. */
  asset_version?: number | null; asset_sha256?: string | null
}

export interface Performance {
  id: string; client_id: string; campaign_id: string | null; ad_id: string | null; day: string
  spend: number; impressions: number; reach: number | null; clicks: number; landing_views: number | null; platform_leads: number | null
  source: DataSource; import_id: string | null
}

export interface Experiment {
  id: string; client_id: string; client_treatment_id: string | null; campaign_id: string | null; angle_id: string | null; concept_id: string | null
  title: string; category: (typeof EXPERIMENT_CATEGORIES)[number]; design: 'observational' | 'controlled'
  hypothesis: string; objective: string; primary_metric: string; secondary_metrics: string[]; baseline: string | null
  budget: number | null; start_date: string | null; review_date: string | null; decision_rule: string; confounders: string
  status: 'draft' | 'planned' | 'running' | 'in_review' | 'completed' | 'cancelled'
  result: string | null; evidence_status: Exclude<EvidenceStatus, 'untested'> | null; confidence: 'low' | 'medium' | 'high' | null
  decision: string | null; learning: string | null; next_action: string | null; evaluation: Record<string, unknown> | null
  evaluated_by: string | null; evaluated_at: string | null; playbook_version: number | null; owner_id: string | null
  created_at: string; updated_at: string
}

export interface ExperimentVariant {
  id: string; experiment_id: string; label: string; is_control: boolean; ad_id: string | null; asset_id: string | null
  concept_id: string | null; hook_id: string | null; offer_id: string | null; note: string | null
}

export interface Learning {
  id: string; experiment_id: string | null; client_id: string | null; treatment_id: string | null; angle_id: string | null; concept_id: string | null
  title: string; outcome: string; evidence: string; limitations: string; confidence: 'low' | 'medium' | 'high'
  application: string; not_when: string; dimensions: Record<string, string>; review_date: string | null
  status: 'observation' | 'proposed' | 'approved' | 'rejected'; knowledge_id: string | null; created_at: string
}

export interface Research {
  id: string; kind: string; advertiser: string | null; country: string | null; treatment_id: string | null; platform: string | null
  source_url: string | null; external_ad_id: string | null; first_seen: string | null; last_seen: string | null; active: boolean | null
  copy: string | null; headline: string | null; cta: string | null; offer: string | null; format: string | null
  angle_note: string | null; persona_note: string | null; awareness: number | null; visual_note: string | null; landing_url: string | null
  notes: string | null; analysis: Record<string, string>; limitations: string; concept_id: string | null
  status: 'unreviewed' | 'reviewed' | 'used' | 'archived'; source: DataSource; created_at: string
}

export interface Task {
  id: string; client_id: string | null; title: string; body: string; kind: 'task' | 'approval' | 'review' | 'event'; category: string
  status: 'todo' | 'doing' | 'in_review' | 'done' | 'cancelled'; priority: 'low' | 'normal' | 'high' | 'urgent'
  due_date: string | null; assignee_id: string | null; entity_type: string | null; entity_id: string | null
  blocked_by: string | null; recurrence: 'daily' | 'weekly' | 'monthly' | null; dedupe_key: string | null
  created_by: string | null; created_at: string; completed_at: string | null
}

export interface Opportunity {
  id: string; dedupe_key: string; client_id: string | null; kind: string; title: string; reasoning: string
  evidence: Record<string, unknown>; href: string | null; score: number; origin: 'rules' | 'ai'
  status: 'open' | 'dismissed' | 'deferred' | 'approved' | 'converted' | 'resolved'; defer_until: string | null; task_id: string | null
}

export interface Report {
  id: string; client_id: string | null; kind: string; title: string; period_from: string; period_to: string
  content: Record<string, unknown>; commentary: Record<string, string>; status: 'draft' | 'in_review' | 'approved' | 'archived'
  approved_by: string | null; created_at: string; updated_at: string
}

export interface Prompt {
  id: string; code: string; title: string; purpose: string; body: string; version: number
  status: 'draft' | 'approved' | 'archived'; updated_at: string
}

export interface Settings {
  methodology_name: string; agency_code: string
  budget_heuristics: { monthly: number; min: number; max: number }[]
  thresholds: Record<string, number>
  weekly_rhythm: { day: string; title: string; body: string }[]
  external_event_allowlist: string[]
}

export interface Activity {
  id: string; actor_id: string | null; actor_kind: 'user' | 'automation' | 'sync' | 'ai'; action: string
  entity_type: string | null; entity_id: string | null; client_id: string | null; detail: Record<string, unknown>; created_at: string
}

export interface Staff { user_id: string; role: MktRole; active: boolean }

/** Counts from the CRM for one campaign/ad reference. No lead is in here. */
export interface FunnelRow {
  campaign_ref: string | null; ad_ref: string | null
  leads: number; contacted: number; qualified: number; booked: number; attended: number; won: number; lost: number
  sales_count: number; sales_minor: number; currency: string | null
}
