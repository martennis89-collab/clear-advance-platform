-- ============================================================================
-- Marketing OS: structure for the intelligence library
-- ============================================================================
-- Four nullable-or-defaulted columns on three existing `mkt_` tables, so that
-- what the library knows about an angle, a concept and a source is held in
-- named fields a screen can filter on, instead of in paragraphs.
--
-- It only ADDS. No existing column, row, policy, trigger or function changes;
-- the tables keep the row level security and grants 0038 gave them, which
-- cover new columns. Every existing row reads exactly as before: an empty
-- object, or null. Re-runnable.
--
-- Nothing here selects, ranks or starts anything. `iteration_of` records that
-- one concept is a reworking of another, so that reworkings are not counted as
-- new ideas; it does not create an experiment or a campaign.

-- An angle's structured description: its family, the question it answers, the
-- proof it needs, the formats and funnel stages it suits, its sources.
alter table public.mkt_angles
  add column if not exists data jsonb not null default '{}'::jsonb;

-- How a concept is classified for creative diversity (offer, proof mechanism,
-- storytelling approach, visual treatment, funnel stage, kind of CTA). The
-- other dimensions already have columns: personas, motivations, objections,
-- formats, awareness.
alter table public.mkt_concepts
  add column if not exists taxonomy jsonb not null default '{}'::jsonb;

-- The concept this one is an iteration of. Null for a concept that stands on
-- its own. A concept cannot be its own parent.
alter table public.mkt_concepts
  add column if not exists iteration_of uuid references public.mkt_concepts (id) on delete set null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'mkt_concepts_not_own_parent') then
    alter table public.mkt_concepts add constraint mkt_concepts_not_own_parent check (iteration_of is null or iteration_of <> id);
  end if;
end $$;
create index if not exists mkt_concepts_iteration_idx on public.mkt_concepts (iteration_of) where iteration_of is not null;

-- Where a knowledge item comes from, which is a different question from what
-- kind of claim it is (`evidence_class`). An official brand page and our own
-- reading of it must not look alike in a list.
alter table public.mkt_knowledge
  add column if not exists provenance text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'mkt_knowledge_provenance_check') then
    alter table public.mkt_knowledge add constraint mkt_knowledge_provenance_check check (provenance is null or provenance in (
      'official_brand', 'official_corporate', 'published_case_study', 'third_party_archive',
      'observed_advertising', 'platform_official', 'external_practitioner', 'clearadvance_interpretation', 'hypothesis'));
  end if;
end $$;
create index if not exists mkt_knowledge_provenance_idx on public.mkt_knowledge (provenance) where provenance is not null;
create index if not exists mkt_knowledge_tags_idx on public.mkt_knowledge using gin (tags);

comment on column public.mkt_angles.data is 'Structured description of the angle (family, question answered, proof required, formats, funnel stages, sources). Library reference, not a selection.';
comment on column public.mkt_concepts.taxonomy is 'Creative-diversity classification: offer, proof, story, visual treatment, funnel stage, CTA kind.';
comment on column public.mkt_concepts.iteration_of is 'The concept this one reworks. An iteration is not counted as a distinct concept.';
comment on column public.mkt_knowledge.provenance is 'Where the item comes from: official brand, corporate announcement, case study, archive, observed ad, platform, practitioner, our interpretation, or a hypothesis.';
