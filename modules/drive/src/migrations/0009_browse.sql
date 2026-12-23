-- Tri, recherche par nom, récents et favoris (D-102). Seulement des ajouts : une instance est en service.

-- Nom comparé sans casse (name_key) ni accents : les signes combinants U+0300 à U+036F sont retirés après
-- décomposition. Le sigma final (ς) devient σ : la mise en minuscules le choisit d'après la fin du mot. Calculée par Postgres : une ligne ne peut pas s'en écarter. Même calcul que searchWords
-- (domain/search.ts). La table est réécrite une fois.
alter table drive.nodes
  add column search_key text not null
    generated always as (translate(regexp_replace(normalize(name_key, NFD), '[\u0300-\u036f]', '', 'g'), 'ς', 'σ')) stored;

create index nodes_recent on nodes (tenant_id, root_id, updated_at desc, node_id desc)
  where kind = 'file' and trashed_at is null;

-- Favoris par utilisateur : une colonne du nœud serait fausse dès le partage. Effacés avec le nœud.
create table favorites (
  tenant_id uuid not null,
  user_id uuid not null,
  node_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id, node_id),
  foreign key (tenant_id, node_id) references nodes (tenant_id, node_id) on delete cascade
);
create index favorites_node on favorites (tenant_id, node_id);

alter table drive.favorites enable row level security;
alter table drive.favorites force row level security;
create policy tenant_isolation on drive.favorites
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
