-- Tickets d'archive : plusieurs éléments téléchargés en un ZIP. Seulement un ajout : une instance est en service.
-- Table à part de download_tickets : un ticket de fichier ne vaut jamais pour une archive, ni l'inverse.
-- Les éléments sont revérifiés un par un (droit, statut d'analyse) au retrait : pas de clé étrangère, un élément
-- effacé entre-temps ne donne plus rien.
create table archive_tickets (
  tenant_id uuid not null,
  ticket_hash bytea not null check (octet_length(ticket_hash) = 32),
  user_id uuid not null,
  node_ids uuid[] not null check (cardinality(node_ids) between 1 and 10000),
  uses integer not null default 0 check (uses >= 0),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, ticket_hash)
);
create index archive_tickets_expiry on archive_tickets (tenant_id, expires_at);

alter table drive.archive_tickets enable row level security;
alter table drive.archive_tickets force row level security;
create policy tenant_isolation on drive.archive_tickets
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
