-- Utilisateurs liés à Keycloak et groupes (docs/02-architecture.md §3, §4).
-- L'appartenance aux groupes est une relation authz (group:G#member @ user:U), pas une table d'identity.
create table users (
  user_id uuid primary key,
  tenant_id uuid not null,
  -- D-20 : un compte Keycloak appartient à un seul tenant.
  keycloak_sub text not null unique check (char_length(keycloak_sub) between 1 and 255),
  email text not null check (char_length(email) between 3 and 320),
  display_name text not null check (char_length(display_name) between 1 and 200),
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_at timestamptz not null default now()
);
create unique index users_tenant_email on users (tenant_id, lower(email));

alter table identity.users enable row level security;
alter table identity.users force row level security;
create policy tenant_isolation on identity.users
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

create table groups (
  group_id uuid primary key,
  tenant_id uuid not null,
  name text not null check (char_length(name) between 1 and 200),
  created_at timestamptz not null default now()
);
create unique index groups_tenant_name on groups (tenant_id, lower(name));

alter table identity.groups enable row level security;
alter table identity.groups force row level security;
create policy tenant_isolation on identity.groups
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
