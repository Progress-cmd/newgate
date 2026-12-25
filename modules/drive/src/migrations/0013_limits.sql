-- Bornes de consommation (D-119). Seulement des ajouts : une instance est en service.

-- Éléments du tenant, corbeille comprise, racines exceptées. Nul : pas encore compté ; la prochaine création compte
-- alors ce qui existe (la RLS forcée empêche de le faire ici, pour tous les tenants).
alter table drive.usage add column node_count bigint check (node_count >= 0);

-- Volume enregistré par chaque personne, heure par heure : effacer un fichier ne le rend pas. Une ligne de plus de
-- 24 h est effacée au prochain envoi dans le tenant.
create table sent_volumes (
  tenant_id uuid not null,
  user_id uuid not null,
  hour timestamptz not null,
  bytes bigint not null check (bytes >= 0),
  primary key (tenant_id, user_id, hour)
);

alter table drive.sent_volumes enable row level security;
alter table drive.sent_volumes force row level security;
create policy tenant_isolation on drive.sent_volumes
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
