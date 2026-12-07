-- Relations du modèle de droits unique (docs/02-architecture.md §6, D-33).
-- Exemple : folder:F1#viewer @ group:G#member ; file:D#parent @ folder:F1.
create table relations (
  tenant_id uuid not null,
  object_type text not null check (object_type ~ '^[a-z][a-z_]{1,30}$'),
  object_id uuid not null,
  relation text not null
    check (relation in ('owner', 'editor', 'commenter', 'viewer', 'parent', 'member')),
  subject_type text not null check (subject_type ~ '^[a-z][a-z_]{1,30}$'),
  subject_id uuid not null,
  -- '' : le sujet lui-même ; 'member' : les membres du groupe (ensemble de sujets).
  subject_relation text not null default '' check (subject_relation in ('', 'member')),
  created_at timestamptz not null default now(),
  primary key (tenant_id, object_type, object_id, relation, subject_type, subject_id, subject_relation)
);
create index relations_subject on relations (tenant_id, subject_type, subject_id, subject_relation);

alter table authz.relations enable row level security;
alter table authz.relations force row level security;
create policy tenant_isolation on authz.relations
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
