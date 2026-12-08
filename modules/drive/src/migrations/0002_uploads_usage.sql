-- Quota du tenant (D-45) : used_bytes = somme des contenus, reserved_bytes = somme des sessions.
-- La réservation se fait en une seule instruction conditionnelle : jamais de dépassement.
create table usage (
  tenant_id uuid primary key,
  used_bytes bigint not null default 0 check (used_bytes >= 0),
  reserved_bytes bigint not null default 0 check (reserved_bytes >= 0)
);

alter table drive.usage enable row level security;
alter table drive.usage force row level security;
create policy tenant_isolation on drive.usage
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Sessions de téléversement (D-42) : réservées par POST, réclamées une seule fois par le PUT du
-- contenu (pending → receiving), supprimées à la finalisation, à l'annulation ou à l'expiration.
create table uploads (
  tenant_id uuid not null,
  upload_id uuid not null,
  user_id uuid not null,
  parent_id uuid not null,
  name text not null check (char_length(name) between 1 and 255),
  name_key text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  -- Contenu à créer : sa clé S3 est connue avant le transfert (nettoyage possible à l'expiration).
  blob_id uuid not null,
  status text not null default 'pending' check (status in ('pending', 'receiving')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, upload_id),
  unique (tenant_id, blob_id),
  foreign key (tenant_id, parent_id) references nodes (tenant_id, node_id)
);
create index uploads_user on uploads (tenant_id, user_id);
create index uploads_expiry on uploads (tenant_id, expires_at);
create index uploads_parent on uploads (tenant_id, parent_id);

alter table drive.uploads enable row level security;
alter table drive.uploads force row level security;
create policy tenant_isolation on drive.uploads
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
