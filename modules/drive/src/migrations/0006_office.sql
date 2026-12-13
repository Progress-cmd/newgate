-- Édition Office (D-86, D-87) : jetons, verrous et ordre des enregistrements.

-- Jetons d'édition, sur le modèle de download_tickets : seule l'empreinte SHA-256 est stockée.
create table edit_tokens (
  tenant_id uuid not null,
  token_hash bytea not null check (octet_length(token_hash) = 32),
  user_id uuid not null,
  node_id uuid not null,
  can_write boolean not null,
  -- Ce jeton a déjà fait archiver un contenu : il n'en archivera pas d'autre.
  archived boolean not null default false,
  -- Dernier contenu écrit par ce jeton. Sans clé étrangère : il peut avoir été effacé depuis.
  written_blob_id uuid,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, token_hash),
  foreign key (tenant_id, node_id) references nodes (tenant_id, node_id) on delete cascade
);
create index edit_tokens_expiry on edit_tokens (tenant_id, expires_at);
create index edit_tokens_node on edit_tokens (tenant_id, node_id);

alter table drive.edit_tokens enable row level security;
alter table drive.edit_tokens force row level security;
create policy tenant_isolation on drive.edit_tokens
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Verrous WOPI, un par fichier. Un verrou expiré équivaut à une absence de verrou.
create table edit_locks (
  tenant_id uuid not null,
  node_id uuid not null,
  lock_id text not null check (char_length(lock_id) between 1 and 1024),
  -- Un contenu a déjà été archivé sous ce verrou : le contenu courant a été écrit sous lui.
  archived boolean not null default false,
  expires_at timestamptz not null,
  primary key (tenant_id, node_id),
  foreign key (tenant_id, node_id) references nodes (tenant_id, node_id) on delete cascade
);
create index edit_locks_expiry on edit_locks (tenant_id, expires_at);

alter table drive.edit_locks enable row level security;
alter table drive.edit_locks force row level security;
create policy tenant_isolation on drive.edit_locks
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Ordre des enregistrements : un numéro pris au début de chacun, gardé avec le contenu qu'il écrit. Un
-- enregistrement lent ne peut ainsi pas écraser un plus récent. Une séquence et non l'heure, qui peut
-- reculer ou se répéter. Nul : contenu jamais enregistré par l'éditeur ni restauré.
create sequence save_order;
alter table drive.nodes add column save_seq bigint;

-- Réserve d'un enregistrement en cours : même nettoyage qu'un téléversement si core s'arrête, mais
-- hors d'atteinte des routes d'envoi et de leur limite. parent_id est alors le fichier lui-même.
alter table drive.uploads add column edit boolean not null default false;
