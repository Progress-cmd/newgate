-- Versions des fichiers (D-87). Un contenu remplacé reste dans blobs, cité par sa version ; après
-- une restauration, un même contenu est cité à la fois par le fichier et par une version. Il n'est
-- effacé qu'une fois cité par personne (releaseBlobs).
create table versions (
  tenant_id uuid not null,
  version_id uuid not null,
  node_id uuid not null,
  blob_id uuid not null,
  size_bytes bigint not null check (size_bytes >= 0),
  -- Auteur de ce contenu, et date à laquelle il est devenu courant.
  author_id uuid not null,
  content_at timestamptz not null,
  -- Date d'archivage : ordre des versions. Heure réelle et non now(), figée au début de la
  -- transaction : deux remplacements se suivent dans l'ordre où ils ont pris le verrou.
  created_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id, version_id),
  foreign key (tenant_id, node_id) references nodes (tenant_id, node_id) on delete cascade,
  foreign key (tenant_id, blob_id) references blobs (tenant_id, blob_id)
);
create index versions_node on versions (tenant_id, node_id, created_at desc, version_id desc);
create index versions_blob on versions (tenant_id, blob_id);

alter table drive.versions enable row level security;
alter table drive.versions force row level security;
create policy tenant_isolation on drive.versions
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Auteur et date du contenu courant. Nuls pour les fichiers d'avant les versions : on lit alors
-- owner_id et created_at. Pas de mise à jour ici : sous RLS forcée, elle ne toucherait aucune ligne.
alter table drive.nodes add column content_author_id uuid, add column content_at timestamptz;
