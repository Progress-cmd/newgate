-- Tickets de téléchargement (D-46) : 5 minutes, liés à l'utilisateur, au nœud et à son contenu.
-- Seule l'empreinte SHA-256 du ticket est stockée ; uses borne les requêtes par ticket.
create table download_tickets (
  tenant_id uuid not null,
  ticket_hash bytea not null check (octet_length(ticket_hash) = 32),
  user_id uuid not null,
  node_id uuid not null,
  blob_id uuid not null,
  uses integer not null default 0 check (uses >= 0),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, ticket_hash),
  foreign key (tenant_id, node_id) references nodes (tenant_id, node_id) on delete cascade,
  foreign key (tenant_id, blob_id) references blobs (tenant_id, blob_id) on delete cascade
);
create index download_tickets_expiry on download_tickets (tenant_id, expires_at);
create index download_tickets_node on download_tickets (tenant_id, node_id);
create index download_tickets_blob on download_tickets (tenant_id, blob_id);

alter table drive.download_tickets enable row level security;
alter table drive.download_tickets force row level security;
create policy tenant_isolation on drive.download_tickets
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
