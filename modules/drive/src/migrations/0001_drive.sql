-- Arborescence et contenus du drive (D-43, D-44). Toute clé étrangère est composite
-- (tenant_id, …) : les contrôles d'intégrité de Postgres ignorent RLS, une clé simple pourrait
-- désigner la ligne d'un autre tenant (docs/securite/drive.md).

-- Un contenu = un objet S3 de clé t/{tenant_id}/drive/{blob_id} (D-23). Séparé des nœuds pour
-- les versions (1.5).
create table blobs (
  tenant_id uuid not null,
  blob_id uuid not null,
  size_bytes bigint not null check (size_bytes >= 0),
  sha256 bytea not null check (octet_length(sha256) = 32),
  created_at timestamptz not null default now(),
  primary key (tenant_id, blob_id)
);

alter table drive.blobs enable row level security;
alter table drive.blobs force row level security;
create policy tenant_isolation on drive.blobs
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Racine (une par utilisateur), dossiers et fichiers. La corbeille ne marque que l'élément
-- supprimé : ses descendants sont masqués par leur ancêtre.
create table nodes (
  tenant_id uuid not null,
  node_id uuid not null,
  kind text not null check (kind in ('root', 'folder', 'file')),
  -- Propriétaire de la racine : la relation authz owner se reconstruit d'après lui.
  owner_id uuid not null,
  root_id uuid not null,
  parent_id uuid,
  name text not null,
  -- Clé d'unicité : NFC en minuscules (calculée par l'application, D-44).
  name_key text not null,
  blob_id uuid,
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  trashed_at timestamptz,
  primary key (tenant_id, node_id),
  foreign key (tenant_id, parent_id) references nodes (tenant_id, node_id),
  foreign key (tenant_id, root_id) references nodes (tenant_id, node_id),
  foreign key (tenant_id, blob_id) references blobs (tenant_id, blob_id),
  check ((kind = 'root') = (parent_id is null)),
  check (kind <> 'root' or (root_id = node_id and trashed_at is null and name = '')),
  check (kind = 'root' or char_length(name) between 1 and 255),
  check ((kind = 'file') = (blob_id is not null))
);
-- Un nom par dossier parmi les éléments vivants.
create unique index nodes_live_name on nodes (tenant_id, parent_id, name_key)
  where trashed_at is null;
create unique index nodes_root_of_owner on nodes (tenant_id, owner_id) where kind = 'root';
create index nodes_parent on nodes (tenant_id, parent_id);
create index nodes_trash on nodes (tenant_id, root_id, trashed_at) where trashed_at is not null;
create index nodes_blob on nodes (tenant_id, blob_id) where blob_id is not null;

alter table drive.nodes enable row level security;
alter table drive.nodes force row level security;
create policy tenant_isolation on drive.nodes
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
